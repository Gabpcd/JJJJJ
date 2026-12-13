"""Run the unchanged fixture Gradle command; publish only a closed diagnostic.

No raw output is printed or written to disk. A rejected capture is drained to
EOF without cancelling Gradle. Categories are observed signals, not root causes.

One bounded retry: only when the closed diagnostic of the first attempt is
exactly a dependency resolution signal (Gradle exit 1, complete capture, no
failed task, no other category). A compile, lint, R8, resource or unknown
failure is never retried. The job summary and log only repeat closed values
that already passed the schema check.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

MAX_CAPTURE_BYTES = 8 * 1024 * 1024
READ_BYTES = 64 * 1024
MAX_JSON_BYTES = 8192
OUTPUT_PARTS = ('test-results', 'android-compiler-diagnostic', 'diagnostic.json')
SCHEMA_VERSION = 3
# The only retried signal; the second attempt is the last one, whatever it says.
RETRY_CATEGORY = 'dependency_resolution'
RETRY_DELAY_SECONDS = 30
MAX_ATTEMPTS = 2
COMMANDS = {
    'debug': ('./gradlew', '--no-daemon', 'assembleDebug'),
    'optimized': ('./gradlew', '--no-daemon', 'assembleRecetteOptimized'),
}
# Names are constants from the requested variants, never inferred from output.
TASKS = {
    variant: frozenset(':app:' + name for name in (
        'assemble' + suffix,
        'check' + suffix + 'AarMetadata',
        'check' + suffix + 'DuplicateClasses',
        'compile' + suffix + 'JavaWithJavac',
        'compile' + suffix + 'Kotlin',
        'dexBuilder' + suffix,
        'mergeExtDex' + suffix,
        'merge' + suffix + 'Assets',
        'merge' + suffix + 'JavaResource',
        'merge' + suffix + 'NativeLibs',
        'merge' + suffix + 'Resources',
        'package' + suffix,
        'process' + suffix + 'MainManifest',
        'process' + suffix + 'Manifest',
        'process' + suffix + 'ManifestForPackage',
        'process' + suffix + 'Resources',
        'strip' + suffix + 'DebugSymbols',
        'validateSigning' + suffix,
    ))
    for variant, suffix in (('debug', 'Debug'), ('optimized', 'RecetteOptimized'))
}
TASKS['optimized'] |= frozenset({':app:minifyRecetteOptimizedWithR8',
                               ':app:shrinkRecetteOptimizedRes',
                               ':app:lintVitalAnalyzeRecetteOptimized',
                               ':app:lintVitalReportRecetteOptimized',
                               ':app:lintVitalRecetteOptimized'})
SIGNALS = {
    'android_lint_fatal': r'^(?:> )?Lint found fatal errors while assembling a release target\.$',
    'r8_missing_classes': r'^(?:ERROR: )?Missing classes detected while running R8(?:\.|$)',
    'r8_compilation': r'^(?:> )?R8: Compilation failed(?:\b)',
    'resource_linker': r'^(?:> )?Android resource linking failed$',
    'manifest': r'^(?:> )?Manifest merger failed(?:\b)',
    'dependency_resolution': r'^(?:> )?Could not resolve (?:all (?:files|dependencies|artifacts) for configuration\b|all task dependencies\b)',
    'java_compile': r'^(?:> )?Compilation failed; see the compiler error output for details\.$',
    'kotlin_compile': r'^(?:> )?A failure occurred while executing org\.jetbrains\.kotlin\.compilerRunner\.',
    'gradle_configuration': r'^(?:> )?(?:A problem occurred (?:configuring project|evaluating (?:root )?project)\b|Could not (?:compile|open) (?:settings|build) file\b)',
    'gradle_daemon': r'^(?:> )?Gradle build daemon disappeared unexpectedly(?:\b)',
    'disk_space': r'^(?:> )?(?:java\.io\.IOException: )?No space left on device$',
}
# Public issue IDs verified against Google's lint-checks 31.13.0 sources.
# These are observation labels only, never proof that an issue caused failure.
# Unknown IDs and source paths never become output strings.
LINT_ISSUES = frozenset({
    'AaptCrash', 'BlockedPrivateApi', 'DuplicateActivity', 'DuplicatePlatformClasses',
    'ExpiredTargetSdkVersion', 'ExtraTranslation', 'GradleCompatible', 'Instantiatable',
    'LibraryCustomView', 'MissingDefaultResource', 'MockLocation', 'MultipleUsesSdk',
    'NamespaceTypo', 'ResAuto', 'ResourceCycle', 'TestAppLink', 'UniquePermission',
    'UnspecifiedImmutableFlag', 'ValidActionsXml', 'ValidRestrictions',
    'WearableBindListener', 'WrongFolder', 'WrongManifestParent',
})
LINT_FILES = {
    'app_main_manifest': ('android/app/src/main/AndroidManifest.xml', 'app/src/main/AndroidManifest.xml'),
    'app_recette_manifest': ('android/app/src/debug/AndroidManifest.xml', 'app/src/debug/AndroidManifest.xml'),
    'app_main_activity': ('android/app/src/main/java/app/jolene/android/MainActivity.java', 'app/src/main/java/app/jolene/android/MainActivity.java'),
    'app_strings': ('android/app/src/main/res/values/strings.xml', 'app/src/main/res/values/strings.xml'),
    'app_colors': ('android/app/src/main/res/values/colors.xml', 'app/src/main/res/values/colors.xml'),
    'app_styles': ('android/app/src/main/res/values/styles.xml', 'app/src/main/res/values/styles.xml'),
    'app_data_extraction_rules': ('android/app/src/main/res/xml/data_extraction_rules.xml', 'app/src/main/res/xml/data_extraction_rules.xml'),
    'app_backup_rules': ('android/app/src/main/res/xml/backup_rules.xml', 'app/src/main/res/xml/backup_rules.xml'),
    'app_file_paths': ('android/app/src/main/res/xml/file_paths.xml', 'app/src/main/res/xml/file_paths.xml'),
    'app_recette_network_security': ('android/app/src/debug/res/xml/recette_network_security.xml', 'app/src/debug/res/xml/recette_network_security.xml'),
    'app_recette_firebase': ('android/app/src/debug/res/values/recette_firebase.xml', 'app/src/debug/res/values/recette_firebase.xml'),
}
# Accept only complete conventional lint location lines. Raw paths, line numbers
# and diagnostic prose are consumed privately and never added to the JSON.
LINT_PREFIX = r'^(?:> )?[^:\r\n]+:[1-9][0-9]*(?::[1-9][0-9]*)?: (?:Error|Fatal): [^\r\n]+ \['
for issue in LINT_ISSUES:
    SIGNALS['lint_issue_' + issue] = LINT_PREFIX + re.escape(issue) + r'\]$'
for label, paths in LINT_FILES.items():
    # GitHub's exact public workspace path, plus unambiguous repository/cwd paths.
    # A plugin's src/main/... suffix must never be labelled as an app source.
    admitted = (*paths, '/home/runner/work/JJJJJ/JJJJJ/' + paths[0])
    known_paths = '|'.join(re.escape(path) for path in admitted)
    SIGNALS['lint_file_' + label] = (
        r'^(?:> )?(?:' + known_paths + r'):'
        r'[1-9][0-9]*(?::[1-9][0-9]*)?: (?:Error|Fatal): [^\r\n]+ '
        r'\[[A-Za-z][A-Za-z0-9_]{0,79}\]$')
CATEGORIES = frozenset(SIGNALS) | {'unclassified_failure'}
# Which declared repository a failed download named, as a fixed label. The host
# is read from Gradle's own transfer error lines and mapped; it is never output.
# Declared: google() and mavenCentral() (android/, every plugin), the Gradle
# plugin portal (Capacitor plugin buildscripts), the wrapper distribution.
REPOSITORY_HOSTS = {
    'dl.google.com': 'google_maven', 'maven.google.com': 'google_maven',
    'repo.maven.apache.org': 'maven_central', 'repo1.maven.org': 'maven_central',
    'plugins.gradle.org': 'gradle_plugin_portal', 'plugins-artifacts.gradle.org': 'gradle_plugin_portal',
    'services.gradle.org': 'gradle_distribution', 'downloads.gradle.org': 'gradle_distribution',
}
REPOSITORIES = frozenset(REPOSITORY_HOSTS.values()) | {'other_host'}
TRANSFER_HOST = re.compile(
    r"^(?:> )?(?:Could not (?:GET|HEAD|get resource|download)\b[^']*'https?://([A-Za-z0-9.-]+)(?::[0-9]+)?/"
    r"|Connect to ([A-Za-z0-9.-]+):[0-9]+ \["
    # Gradle wrapper (HttpURLConnection) download of the distribution.
    r"|.*\bfor URL: https?://([A-Za-z0-9.-]+)(?::[0-9]+)?/)")
STATUS_CODE = re.compile(r'(?:Received status code|Server returned HTTP response code:) ([1-5][0-9]{2})\b')
# Gradle reports a module absent from every repository (each answered 404) as
# "Could not find group:name:version." rather than with a status code.
NOT_FOUND = re.compile(r'^(?:> )?Could not find [A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.+-]+)?\.$')
NETWORK_ERRORS = {
    'timeout': r'\b(?:Read|Connect|connect|Connection) timed out\b|SocketTimeoutException',
    'connection_refused': r'\bConnection refused\b',
    'connection_reset': r'\bConnection reset\b',
    'tls_handshake': r'Remote host terminated the handshake|SSLHandshakeException',
    'dns': r'Temporary failure in name resolution|Name or service not known|UnknownHostException',
}
TRANSFER_ERRORS = frozenset(NETWORK_ERRORS) | {'http_5xx', 'http_429', 'http_404', 'http_auth', 'http_other'}


def status_label(code):
    code = int(code)
    if 500 <= code <= 599:
        return 'http_5xx'
    return {429: 'http_429', 404: 'http_404', 401: 'http_auth', 403: 'http_auth'}.get(code, 'http_other')
STATUSES = frozenset({'complete', 'output_limit_refused', 'text_format_refused',
                      'collection_failed', 'launch_failed', 'context_refused'})
FAILED_TASK = re.compile(r"^(?:Execution failed for task '([^']+)'\.|> Task (\S+) FAILED)$")
KEYS = frozenset({'schemaVersion', 'variant', 'compilerStarted', 'gradleExitCode',
                  'wrapperExitCode', 'diagnosticStatus', 'assemblyResult',
                  'failureCategories', 'failedTasks', 'unrecognizedFailedTask',
                  'attempts', 'retryReason', 'transferRepositories', 'transferErrors'})


def exit_code(returncode):
    # subprocess represents a POSIX signal with a negative return code.
    if type(returncode) is not int or not -127 <= returncode <= 255:
        raise ValueError('INVALID_PROCESS_STATUS')
    return 128 - returncode if returncode < 0 else returncode


def closed_document(variant, started, code, status, signals=(), tasks=(), unknown=False,
                    repositories=(), errors=()):
    complete = status == 'complete'
    failed = code is not None and code != 0
    return {
        'schemaVersion': SCHEMA_VERSION,
        'variant': variant if variant in COMMANDS else 'unknown',
        'compilerStarted': started,
        'gradleExitCode': code,
        'wrapperExitCode': code if failed else (0 if complete and code == 0 else 1),
        'diagnosticStatus': status,
        'assemblyResult': 'unknown' if code is None else ('failed' if failed else 'succeeded'),
        'failureCategories': sorted(signals or {'unclassified_failure'}) if complete and failed else [],
        'failedTasks': sorted(tasks) if complete and failed else [],
        'unrecognizedFailedTask': bool(unknown) if complete and failed else False,
        'attempts': 1,
        'retryReason': None,
        # Observations only (a 5xx label is not proof the outage caused failure).
        'transferRepositories': sorted(repositories) if complete and failed else [],
        'transferErrors': sorted(errors) if complete and failed else [],
    }


def collect(pipe):
    """Retain at most 8 MiB; on overflow discard everything and keep draining."""
    capture = bytearray()
    refused = False
    while True:
        chunk = pipe.read(READ_BYTES)
        if not chunk:
            break
        if not isinstance(chunk, bytes):
            raise ValueError('INVALID_CAPTURE')
        if refused:
            continue
        if len(capture) + len(chunk) > MAX_CAPTURE_BYTES:
            refused = True
            capture.clear()
        else:
            capture.extend(chunk)
    return None if refused else capture


def classify(capture, variant, code):
    if capture is None:
        return closed_document(variant, True, code, 'output_limit_refused')
    try:
        content = capture.decode('utf-8', errors='strict')
    except UnicodeError:
        return closed_document(variant, True, code, 'text_format_refused')
    # No partial classification of binary/terminal-control output.
    if re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', content):
        return closed_document(variant, True, code, 'text_format_refused')
    signals, tasks, unknown = set(), set(), False
    repositories, errors = set(), set()
    if code != 0:
        for line in content.splitlines():
            line = line.strip()
            for category, pattern in SIGNALS.items():
                if re.search(pattern, line):
                    signals.add(category)
            host = TRANSFER_HOST.search(line)
            if host:
                name = host.group(1) or host.group(2) or host.group(3)
                repositories.add(REPOSITORY_HOSTS.get(name.lower(), 'other_host'))
            status = STATUS_CODE.search(line)
            if status:
                errors.add(status_label(status.group(1)))
            if NOT_FOUND.search(line):
                errors.add('http_404')
            for label, pattern in NETWORK_ERRORS.items():
                if re.search(pattern, line):
                    errors.add(label)
            match = FAILED_TASK.fullmatch(line)
            if match:
                candidate = match.group(1) or match.group(2)
                if candidate in TASKS[variant]:
                    tasks.add(candidate)
                else:
                    unknown = True
    return closed_document(variant, True, code, 'complete', signals, tasks, unknown,
                           repositories, errors)


def run_compiler(root, variant, launcher=subprocess.Popen):
    """The injected launcher exists for pure tests, never as a CLI option."""
    if variant not in COMMANDS:
        return closed_document(variant, False, None, 'context_refused')
    try:
        process = launcher(list(COMMANDS[variant]), cwd=root / 'android',
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except Exception:
        return closed_document(variant, False, None, 'launch_failed')
    capture, collection_failed = None, False
    try:
        try:
            capture = collect(process.stdout)
        except Exception:
            collection_failed = True
        finally:
            process.stdout.close()
        code = exit_code(process.wait())
    except Exception:
        return closed_document(variant, True, None, 'collection_failed')
    if collection_failed:
        return closed_document(variant, True, code, 'collection_failed')
    try:
        return classify(capture, variant, code)
    except Exception:
        return closed_document(variant, True, code, 'collection_failed')


def retry_reason(document):
    """Return the closed retry reason, or None. Strict: any other signal fails."""
    if (isinstance(document, dict)
            and document.get('compilerStarted') is True
            and document.get('diagnosticStatus') == 'complete'
            # assemblyResult is not tested: closed_document derives 'failed'
            # from a non-null non-zero gradleExitCode, so code 1 implies it.
            and type(document.get('gradleExitCode')) is int
            and document.get('gradleExitCode') == 1
            and document.get('failureCategories') == [RETRY_CATEGORY]
            and document.get('failedTasks') == []
            and document.get('unrecognizedFailedTask') is False):
        return RETRY_CATEGORY
    return None


def run_assembly(root, variant, launcher=subprocess.Popen, pause=time.sleep):
    """At most two Gradle runs; the returned document is the last attempt's.

    attempts=2 with retryReason set fully determines the first attempt: it can
    only have been the exact closed dependency_resolution document above.
    """
    first = run_compiler(root, variant, launcher)
    reason = retry_reason(first)
    if reason is None:
        return first
    pause(RETRY_DELAY_SECONDS)
    second = run_compiler(root, variant, launcher)
    return {**second, 'attempts': MAX_ATTEMPTS, 'retryReason': reason}


def encode_closed(document):
    """Reject unknown fields/values before a single byte reaches the artifact."""
    valid = isinstance(document, dict) and set(document) == KEYS
    valid = valid and type(document['schemaVersion']) is int and document['schemaVersion'] == SCHEMA_VERSION
    valid = valid and document['variant'] in {*COMMANDS, 'unknown'}
    valid = valid and type(document['compilerStarted']) is bool
    valid = valid and (document['gradleExitCode'] is None or
                      (type(document['gradleExitCode']) is int and 0 <= document['gradleExitCode'] <= 255))
    valid = valid and type(document['wrapperExitCode']) is int and 0 <= document['wrapperExitCode'] <= 255
    valid = valid and document['diagnosticStatus'] in STATUSES
    valid = valid and document['assemblyResult'] in {'unknown', 'succeeded', 'failed'}
    valid = valid and type(document['unrecognizedFailedTask']) is bool
    valid = valid and type(document['attempts']) is int and 1 <= document['attempts'] <= MAX_ATTEMPTS
    valid = valid and (document['retryReason'] is None if document['attempts'] == 1
                       else document['retryReason'] == RETRY_CATEGORY)
    for key, allowed in (('transferRepositories', REPOSITORIES), ('transferErrors', TRANSFER_ERRORS),
                         ('failureCategories', CATEGORIES),
                         ('failedTasks', TASKS.get(document.get('variant'), frozenset()))):
        values = document.get(key)
        valid = valid and isinstance(values, list) and len(values) <= len(allowed)
        valid = valid and all(type(value) is str and value in allowed for value in values)
        valid = valid and len(set(values)) == len(values)
    if not valid:
        raise ValueError('CLOSED_SCHEMA_REFUSED')
    encoded = (json.dumps(document, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
    if len(encoded) > MAX_JSON_BYTES:
        raise ValueError('CLOSED_SCHEMA_REFUSED')
    return encoded


def write_closed(root, document):
    encoded = encode_closed(document)
    parent = root
    for part in OUTPUT_PARTS[:-1]:
        parent = parent / part
        if parent.is_symlink():
            raise ValueError('UNSAFE_OUTPUT_PATH')
        parent.mkdir(mode=0o700, exist_ok=True)
    output = parent / OUTPUT_PARTS[-1]
    # O_EXCL refuses stale files and symlinks; no inherited artifact is replaced.
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(encoded)


RESULT_LABELS = {'succeeded': 'réussi', 'failed': 'échec', 'unknown': 'inconnu'}


def labels(values, empty):
    return ', '.join('`' + value + '`' for value in values) or empty


def summary_text(document, exit_status, artifact_written):
    """Markdown for the job summary, built only from a schema-checked document
    and the step's final exit status (what is announced is what the step does)."""
    encode_closed(document)
    if type(exit_status) is not int or not 0 <= exit_status <= 255 or type(artifact_written) is not bool:
        raise ValueError('CLOSED_SCHEMA_REFUSED')
    code = document['gradleExitCode']
    categories = ', '.join('`' + value + '`' for value in document['failureCategories']) or 'aucune'
    tasks = ', '.join('`' + value + '`' for value in document['failedTasks']) or 'aucune'
    lines = [
        '### Assemblage Android de recette — variante `' + document['variant'] + '`',
        '',
        '- Résultat : ' + RESULT_LABELS[document['assemblyResult']]
        + ' (code Gradle ' + ('inconnu' if code is None else str(code)) + ')',
        '- Statut du diagnostic fermé : `' + document['diagnosticStatus'] + '`',
        '- Catégories observées (signaux, pas une cause établie) : ' + categories,
        '- Tâches en échec reconnues : ' + tasks,
        '- Tâche en échec hors liste : ' + ('oui' if document['unrecognizedFailedTask'] else 'non'),
        '- Dépôts nommés par une erreur de téléchargement : ' + labels(document['transferRepositories'], 'aucun'),
        '- Erreurs de transfert observées : ' + labels(document['transferErrors'], 'aucune'),
        '- Tentatives : ' + str(document['attempts']),
        '- Diagnostic fermé écrit pour l’artefact : ' + ('oui' if artifact_written else 'non'),
        '- Code de sortie de l’étape : ' + str(exit_status) + (' (vert)' if exit_status == 0 else ' (rouge)'),
    ]
    if document['retryReason'] is not None:
        lines.append('- Nouvelle tentative unique après `' + document['retryReason'] + '` à la première '
                     'tentative (résolution ou téléchargement d’une dépendance Gradle impossible, '
                     'sans tâche en échec) ; le résultat ci-dessus est celui de la seconde.')
    if not artifact_written:
        lines.append('- Le diagnostic fermé n’a pas pu être écrit : l’étape échoue quel que soit le résultat de Gradle.')
    return '\n'.join(lines) + '\n'


def annotation_text(document, exit_status, artifact_written):
    """At most one workflow annotation line, closed values only, or None.

    Success is announced only when Gradle succeeded AND the step exits 0;
    every other outcome (failed, unknown code, artifact not written) is an error.
    """
    summary_text(document, exit_status, artifact_written)  # same closed checks
    succeeded = (document['assemblyResult'] == 'succeeded' and exit_status == 0
                 and artifact_written)
    if succeeded:
        if document['retryReason'] is None:
            return None
        return ('::warning title=Assemblage Android de recette::réussi à la seconde tentative'
                ' après ' + document['retryReason'] + ' à la première\n')
    categories = ','.join(document['failureCategories']) or 'aucune'
    retried = (' après une nouvelle tentative (' + document['retryReason'] + ')'
               if document['retryReason'] else '')
    code = document['gradleExitCode']
    artifact = '' if artifact_written else ' ; diagnostic fermé non écrit'
    return ('::error title=Assemblage Android de recette::échec' + retried
            + ' ; résultat ' + document['assemblyResult']
            + ' ; code Gradle ' + ('inconnu' if code is None else str(code))
            + ' ; statut ' + document['diagnosticStatus']
            + ' ; catégories observées : ' + categories
            + ' ; dépôts : ' + (','.join(document['transferRepositories']) or 'aucun')
            + ' ; erreurs de transfert : ' + (','.join(document['transferErrors']) or 'aucune')
            + artifact
            + ' ; code de sortie ' + str(exit_status) + '\n')


def publish_summary(document, exit_status, artifact_written):
    """Best effort, after the exit status is final: never changes it."""
    try:
        annotation = annotation_text(document, exit_status, artifact_written)
        summary = summary_text(document, exit_status, artifact_written)
    except Exception:
        return
    if annotation:
        try:
            sys.stdout.write(annotation)
            sys.stdout.flush()
        except Exception:
            pass
    path = os.environ.get('GITHUB_STEP_SUMMARY')
    if path:
        try:
            with open(path, 'a', encoding='utf-8') as stream:
                stream.write(summary)
        except Exception:
            pass


def main(pause=time.sleep):
    root = Path(__file__).resolve().parents[2]
    variant = os.environ.get('NATIVE_RECETTE_VARIANT')
    valid_context = (len(sys.argv) == 1 and os.environ.get('CI') == 'true'
                     and os.environ.get('NATIVE_RECETTE') == '1')
    document = (run_assembly(root, variant, pause=pause) if valid_context else
                closed_document(variant, False, None, 'context_refused'))
    try:
        write_closed(root, document)
        # A fixed step output gates upload, so a rejected/stale file is never
        # uploaded merely because it already exists in a workspace.
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='ascii') as stream:
            stream.write('diagnostic_ready=true\n')
        artifact_written, status = True, document['wrapperExitCode']
    except Exception:
        # A failed compiler is never turned into success by an artifact error.
        artifact_written, status = False, document['wrapperExitCode'] or 1
    # Published last, from the final status: the announcement matches the exit.
    publish_summary(document, status, artifact_written)
    return status


if __name__ == '__main__':
    try:
        result = main()
    except KeyboardInterrupt:
        result = 130
    except BaseException:
        result = 1
    raise SystemExit(result)
