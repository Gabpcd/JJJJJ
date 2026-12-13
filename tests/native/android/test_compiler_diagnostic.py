"""Pure mock tests: never run Gradle, install, build, or use the network."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('compiler_diagnostic', ROOT / 'scripts/native/android_compiler_diagnostic.py')
diagnostic = importlib.util.module_from_spec(spec)
spec.loader.exec_module(diagnostic)


class MockProcess:
    def __init__(self, content=b'', code=1):
        self.stdout = io.BytesIO(content)
        self.code = code
        self.waited = False

    def wait(self):
        self.waited = True
        return self.code


class DiagnosticTests(unittest.TestCase):
    def result(self, content=b'', code=1, variant='optimized'):
        process = MockProcess(content, code)
        launcher = Mock(return_value=process)
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            result = diagnostic.run_compiler(Path('/fixture'), variant, launcher)
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(stderr.getvalue(), '')
        self.assertTrue(process.waited)
        diagnostic.encode_closed(result)
        return result, launcher

    def test_exact_original_commands_and_cwd_no_new_flags(self):
        for variant, task in [('debug', 'assembleDebug'), ('optimized', 'assembleRecetteOptimized')]:
            result, launcher = self.result(code=0, variant=variant)
            launcher.assert_called_once_with(['./gradlew', '--no-daemon', task],
                cwd=Path('/fixture/android'), stdout=diagnostic.subprocess.PIPE,
                stderr=diagnostic.subprocess.STDOUT)
            self.assertEqual(result['wrapperExitCode'], 0)
            self.assertEqual(result['failureCategories'], [])

    def test_every_nonzero_normal_exit_code_propagates(self):
        for code in range(1, 256):
            result, _ = self.result(code=code)
            self.assertEqual(result['gradleExitCode'], code)
            self.assertEqual(result['wrapperExitCode'], code)
            self.assertEqual(result['assemblyResult'], 'failed')

    def test_signal_exit_codes_match_shell(self):
        for signal, expected in [(-9, 137), (-15, 143), (-2, 130)]:
            result, _ = self.result(code=signal)
            self.assertEqual(result['wrapperExitCode'], expected)

    def test_unknown_exit_code_is_never_success(self):
        for code in [None, True, '0', 256, -128]:
            result, _ = self.result(code=code)
            self.assertIsNone(result['gradleExitCode'])
            self.assertEqual(result['wrapperExitCode'], 1)
            self.assertEqual(result['assemblyResult'], 'unknown')

    def test_fixed_category_signals_only(self):
        fixtures = {
            'android_lint_fatal': b'Lint found fatal errors while assembling a release target.',
            'r8_missing_classes': b'ERROR: Missing classes detected while running R8. private details',
            'r8_compilation': b'R8: Compilation failed to complete',
            'resource_linker': b'Android resource linking failed',
            'manifest': b'> Manifest merger failed with multiple errors',
            'dependency_resolution': b'> Could not resolve all files for configuration secret.',
            'java_compile': b'> Compilation failed; see the compiler error output for details.',
            'kotlin_compile': b'> A failure occurred while executing org.jetbrains.kotlin.compilerRunner.GradleCompilerRunnerWithWorkers',
            'gradle_configuration': b"A problem occurred configuring project ':secret'.",
            'gradle_daemon': b'Gradle build daemon disappeared unexpectedly (secret)',
            'disk_space': b'java.io.IOException: No space left on device',
        }
        self.assertEqual(set(fixtures), {key for key in diagnostic.SIGNALS
                                        if not key.startswith(('lint_issue_', 'lint_file_'))})
        for category, content in fixtures.items():
            result, _ = self.result(content)
            self.assertEqual(result['failureCategories'], [category])

    def test_multiple_signals_are_observations_not_a_chosen_cause(self):
        result, _ = self.result(b'Manifest merger failed\nAndroid resource linking failed\n')
        self.assertEqual(result['failureCategories'], ['manifest', 'resource_linker'])

    def test_lint_vital_tasks_are_fixed_and_only_optimized(self):
        for name in ['lintVitalAnalyzeRecetteOptimized', 'lintVitalReportRecetteOptimized',
                     'lintVitalRecetteOptimized']:
            raw = ('> Task :app:' + name + ' FAILED\n').encode()
            optimized, _ = self.result(raw)
            self.assertEqual(optimized['failedTasks'], [':app:' + name])
            debug, _ = self.result(raw, variant='debug')
            self.assertEqual(debug['failedTasks'], [])
            self.assertTrue(debug['unrecognizedFailedTask'])
            changed, _ = self.result(raw.replace(b' FAILED', b'Canary FAILED'))
            self.assertEqual(changed['failedTasks'], [])

    def test_each_public_lint_issue_is_a_constant_without_prose_or_path(self):
        for issue in diagnostic.LINT_ISSUES:
            raw = ('/private/fakeCredentialCanary/unknown.xml:42: Error: '
                   'SYNTHETIC_PRIVATE_VALUE [' + issue + ']\n').encode()
            result, _ = self.result(raw)
            self.assertEqual(result['failureCategories'], ['lint_issue_' + issue])
            encoded = diagnostic.encode_closed(result)
            for secret in [b'fakeCredentialCanary', b'SYNTHETIC_PRIVATE_VALUE', b'unknown.xml']:
                self.assertNotIn(secret, encoded)

    def test_known_file_labels_accept_only_exact_fixed_source_paths(self):
        for label, paths in diagnostic.LINT_FILES.items():
            for path in (*paths, '/home/runner/work/JJJJJ/JJJJJ/' + paths[0]):
                raw = (path + ':5: Error: private text [Instantiatable]\n').encode()
                result, _ = self.result(raw)
                self.assertEqual(result['failureCategories'],
                                 ['lint_file_' + label, 'lint_issue_Instantiatable'])
                self.assertNotIn(b'/home/runner/work', diagnostic.encode_closed(result))

    def test_plugin_or_ambiguous_suffix_is_never_labelled_as_app_source(self):
        for path in ['src/main/AndroidManifest.xml',
                     '/private/plugin/src/main/AndroidManifest.xml',
                     '/home/runner/work/JJJJJ/JJJJJ/node_modules/plugin/src/main/AndroidManifest.xml',
                     '/private/android/app/src/main/AndroidManifest.xml',
                     '/home/runner/work/JJJJJ/JJJJJ/android/app/src/main/AndroidManifest.xmlCanary']:
            result, _ = self.result((path + ':5: Error: private [Instantiatable]\n').encode())
            self.assertEqual(result['failureCategories'], ['lint_issue_Instantiatable'])

    def test_unknown_lint_ids_and_source_paths_never_become_output(self):
        raw = b'/private/fakeCredentialCanary.xml:9: Error: secret [FakeCredentialCanary]\n'
        result, _ = self.result(raw)
        self.assertEqual(result['failureCategories'], ['unclassified_failure'])
        encoded = diagnostic.encode_closed(result)
        self.assertNotIn(b'FakeCredentialCanary', encoded)
        self.assertNotIn(b'fakeCredentialCanary', encoded)

    def test_lint_signatures_require_complete_lines_and_exact_generic_message(self):
        for raw in [b'Lint found fatal errors while assembling a release target. private',
                    b'/private/a.xml:1: Error: private [Instantiatable] trailing',
                    b'private [Instantiatable]',
                    b'/private/a.xml:1: Error: private [InstantiatableCanary]']:
            result, _ = self.result(raw)
            self.assertEqual(result['failureCategories'], ['unclassified_failure'])

    def test_expanded_closed_document_stays_bounded_with_all_labels(self):
        for variant in diagnostic.COMMANDS:
            value = diagnostic.closed_document(variant, True, 255, 'complete',
                                               diagnostic.CATEGORIES, diagnostic.TASKS[variant], True)
            self.assertLessEqual(len(diagnostic.encode_closed(value)), 8192)

    def test_unknown_output_does_not_claim_a_cause(self):
        result, _ = self.result(b'Unrecognized failure\n')
        self.assertEqual(result['failureCategories'], ['unclassified_failure'])

    def test_only_allowlisted_failed_tasks_of_selected_variant(self):
        raw = (b"> Task :app:minifyRecetteOptimizedWithR8 FAILED\n"
               b"Execution failed for task ':app:processRecetteOptimizedResources'.\n"
               b"> Task :privateSecret:customTask FAILED\n"
               b"> Task :app:assembleDebug FAILED\n"
               b"> Task :app:assembleRecetteOptimized FAILED arbitrary suffix\n")
        result, _ = self.result(raw)
        self.assertEqual(result['failedTasks'], [':app:minifyRecetteOptimizedWithR8', ':app:processRecetteOptimizedResources'])
        self.assertTrue(result['unrecognizedFailedTask'])

    def test_arbitrary_sensitive_text_cannot_be_serialized(self):
        forbidden = ['fakeCredentialCanary', 'https://secret.invalid/path',
                     'com.private.CustomerClass', '/home/private/file.kt',
                     'Authorization: Bearer fakeToken', 'ENV_SECRET=fakeValue']
        raw = ('ERROR: Missing classes detected while running R8. ' + ' '.join(forbidden)
               + "\nExecution failed for task ':fakeCredentialCanary'.\n").encode()
        result, _ = self.result(raw)
        encoded = diagnostic.encode_closed(result).decode()
        for canary in forbidden:
            self.assertNotIn(canary, encoded)
        self.assertLessEqual(len(encoded), diagnostic.MAX_JSON_BYTES)

    def test_schema_rejects_open_keys_values_and_wrong_types(self):
        clean, _ = self.result()
        mutations = [
            {'raw': 'sensitive'}, {'variant': 'secret'},
            {'failureCategories': ['secret']}, {'failedTasks': [':secret:task']},
            {'diagnosticStatus': 'secret'}, {'assemblyResult': 'secret'},
            {'gradleExitCode': 'secret'}, {'wrapperExitCode': True},
            {'unrecognizedFailedTask': 'secret'}, {'compilerStarted': 1},
            {'schemaVersion': True}, {'failureCategories': ['manifest', 'manifest']},
            {'schemaVersion': 1}, {'schemaVersion': 2}, {'attempts': 0}, {'attempts': 3}, {'attempts': True},
            {'attempts': 2}, {'attempts': 2, 'retryReason': 'manifest'},
            {'retryReason': 'dependency_resolution'}, {'retryReason': 'secret'},
        ]
        for mutation in mutations:
            with self.assertRaises(ValueError):
                diagnostic.encode_closed({**clean, **mutation})

    def test_capture_exact_limit_is_complete(self):
        with patch.object(diagnostic, 'MAX_CAPTURE_BYTES', 64):
            result, _ = self.result(b'x' * 64)
        self.assertEqual(result['diagnosticStatus'], 'complete')

    def test_overflow_drains_to_eof_discards_all_classification_and_keeps_exit(self):
        class DrainWitness(io.BytesIO):
            saw_eof = False
            def read(self, size):
                chunk = super().read(min(size, 16))
                self.saw_eof |= not chunk
                return chunk
        process = MockProcess(code=37)
        process.stdout = DrainWitness(b'Android resource linking failed\n' + b'x' * 300)
        with patch.object(diagnostic, 'MAX_CAPTURE_BYTES', 64):
            result = diagnostic.run_compiler(Path('/fixture'), 'optimized', Mock(return_value=process))
        self.assertTrue(process.stdout.saw_eof)
        self.assertTrue(process.waited)
        self.assertEqual(result['wrapperExitCode'], 37)
        self.assertEqual(result['diagnosticStatus'], 'output_limit_refused')
        self.assertEqual(result['failureCategories'], [])
        self.assertEqual(result['failedTasks'], [])

    def test_overflow_on_gradle_success_fails_diagnostic_closed(self):
        with patch.object(diagnostic, 'MAX_CAPTURE_BYTES', 3):
            result, _ = self.result(b'four', code=0)
        self.assertEqual(result['gradleExitCode'], 0)
        self.assertEqual(result['wrapperExitCode'], 1)

    def test_binary_invalid_utf8_and_terminal_controls_refuse_all_classification(self):
        for invalid in [b'\xff', b'\x00', b'\x1b[31m']:
            result, _ = self.result(b'Android resource linking failed\n' + invalid, code=28)
            self.assertEqual(result['diagnosticStatus'], 'text_format_refused')
            self.assertEqual(result['wrapperExitCode'], 28)
            self.assertEqual(result['failureCategories'], [])

    def test_launch_errors_and_invalid_variant_never_echo_exception(self):
        launcher = Mock(side_effect=OSError('fakeCredentialCanary'))
        result = diagnostic.run_compiler(Path('/fixture'), 'optimized', launcher)
        self.assertEqual(result['diagnosticStatus'], 'launch_failed')
        self.assertNotIn('fakeCredentialCanary', diagnostic.encode_closed(result).decode())
        launcher.reset_mock()
        result = diagnostic.run_compiler(Path('/fixture'), 'secret', launcher)
        launcher.assert_not_called()
        self.assertEqual(result['variant'], 'unknown')

    def test_read_error_never_echoes_raw_error_and_keeps_failure(self):
        process = MockProcess(code=44)
        process.stdout = Mock(read=Mock(side_effect=OSError('fakeCredentialCanary')))
        result = diagnostic.run_compiler(Path('/fixture'), 'optimized', Mock(return_value=process))
        self.assertEqual(result['diagnosticStatus'], 'collection_failed')
        self.assertEqual(result['wrapperExitCode'], 44)
        self.assertNotIn('fakeCredentialCanary', diagnostic.encode_closed(result).decode())

    def test_output_is_single_closed_private_file_no_raw_sibling(self):
        result, _ = self.result(b'secret text')
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            diagnostic.write_closed(root, result)
            output = root.joinpath(*diagnostic.OUTPUT_PARTS)
            self.assertEqual(json.loads(output.read_text()), result)
            self.assertEqual(output.stat().st_mode & 0o777, 0o600)
            self.assertEqual(list(output.parent.iterdir()), [output])
            with self.assertRaises(FileExistsError):
                diagnostic.write_closed(root, result)

    def test_output_refuses_symlink_parent(self):
        result, _ = self.result()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'outside').mkdir()
            (root / 'test-results').symlink_to(root / 'outside')
            with self.assertRaises(ValueError):
                diagnostic.write_closed(root, result)
            self.assertEqual(list((root / 'outside').iterdir()), [])

    def test_main_gates_upload_and_keeps_compiler_failure(self):
        document, _ = self.result(code=42)
        with tempfile.TemporaryDirectory() as temp:
            gh_output = Path(temp) / 'step-output'
            env = {'CI': 'true', 'NATIVE_RECETTE': '1', 'NATIVE_RECETTE_VARIANT': 'optimized', 'GITHUB_OUTPUT': str(gh_output)}
            with patch.dict(os.environ, env, clear=True), patch.object(diagnostic.sys, 'argv', ['diagnostic']), \
                 patch.object(diagnostic, 'run_compiler', return_value=document), patch.object(diagnostic, 'write_closed'), \
                 contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(diagnostic.main(), 42)
            self.assertEqual(gh_output.read_text(), 'diagnostic_ready=true\n')

    def test_write_rejection_never_signals_upload_readiness(self):
        for code in [0, 57]:
            document, _ = self.result(code=code)
            with tempfile.TemporaryDirectory() as temp:
                gh_output = Path(temp) / 'step-output'
                env = {'CI': 'true', 'NATIVE_RECETTE': '1', 'NATIVE_RECETTE_VARIANT': 'debug', 'GITHUB_OUTPUT': str(gh_output)}
                with patch.dict(os.environ, env, clear=True), patch.object(diagnostic.sys, 'argv', ['diagnostic']), \
                     patch.object(diagnostic, 'run_compiler', return_value=document), \
                     patch.object(diagnostic, 'write_closed', side_effect=ValueError('secret')), \
                     contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(diagnostic.main(), code or 1)
                self.assertFalse(gh_output.exists())

    def test_invalid_context_never_starts_compiler(self):
        with tempfile.TemporaryDirectory() as temp:
            for env in [{}, {'CI': 'true'}, {'NATIVE_RECETTE': '1'}]:
                env = {**env, 'GITHUB_OUTPUT': str(Path(temp) / 'output')}
                with patch.dict(os.environ, env, clear=True), patch.object(diagnostic.sys, 'argv', ['diagnostic']), \
                     patch.object(diagnostic, 'run_compiler') as compiler, patch.object(diagnostic, 'write_closed'), \
                     contextlib.redirect_stdout(io.StringIO()) as stdout:
                    self.assertEqual(diagnostic.main(), 1)
                    compiler.assert_not_called()
                # The refusal is announced, but only on the captured stream:
                # an uncaptured ::error here became a red annotation on every job.
                self.assertTrue(stdout.getvalue().startswith('::error '))
                self.assertIn('statut context_refused', stdout.getvalue())

    def test_workflow_upload_is_distinct_exact_file_and_gated(self):
        workflow = (ROOT / '.github/workflows/android-native-recette.yml').read_text()
        self.assertIn('python3 scripts/native/android_compiler_diagnostic.py', workflow)
        self.assertIn("if: ${{ !cancelled() && steps.compiler_assembly.outputs.diagnostic_ready == 'true' }}", workflow)
        self.assertIn('path: test-results/android-compiler-diagnostic/diagnostic.json\n', workflow)
        self.assertIn('name: android-compiler-diagnostic-${{ matrix.variant }}-', workflow)
        self.assertIn('path: test-results/android-native/\n', workflow)
        self.assertNotIn('continue-on-error', workflow)



DEPENDENCY = b'> Could not resolve all files for configuration private.\n'


class SequenceLauncher:
    """Hands out one mock Gradle process per launch, in order."""
    def __init__(self, *runs):
        # A run is (content, code), a ready process, or an exception to raise.
        self.processes = [run if not isinstance(run, tuple) else MockProcess(*run) for run in runs]
        self.calls = []

    def __call__(self, command, **kwargs):
        self.calls.append((command, kwargs))
        process = self.processes[len(self.calls) - 1]
        if isinstance(process, BaseException):
            raise process
        return process


class RetryTests(unittest.TestCase):
    def assemble(self, *runs, variant='debug'):
        launcher = SequenceLauncher(*runs)
        pauses = []
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            result = diagnostic.run_assembly(Path('/fixture'), variant, launcher, pauses.append)
        self.assertEqual(stdout.getvalue(), '')
        diagnostic.encode_closed(result)
        return result, launcher, pauses

    def test_dependency_resolution_then_success_is_green_and_says_why(self):
        result, launcher, pauses = self.assemble((DEPENDENCY, 1), (b'BUILD SUCCESSFUL\n', 0))
        self.assertEqual(len(launcher.calls), 2)
        self.assertEqual(launcher.calls[0], launcher.calls[1])
        self.assertEqual(launcher.calls[0][0], ['./gradlew', '--no-daemon', 'assembleDebug'])
        self.assertEqual(pauses, [diagnostic.RETRY_DELAY_SECONDS])
        self.assertEqual(result['wrapperExitCode'], 0)
        self.assertEqual(result['assemblyResult'], 'succeeded')
        self.assertEqual(result['failureCategories'], [])
        self.assertEqual((result['attempts'], result['retryReason']), (2, 'dependency_resolution'))
        summary = diagnostic.summary_text(result, 0, True)
        self.assertIn('- Tentatives : 2', summary)
        self.assertIn('Nouvelle tentative unique après `dependency_resolution`', summary)
        self.assertIn('réussi (code Gradle 0)', summary)
        self.assertTrue(diagnostic.annotation_text(result, 0, True).startswith('::warning '))

    def test_two_dependency_failures_stay_red_without_third_attempt(self):
        result, launcher, pauses = self.assemble((DEPENDENCY, 1), (DEPENDENCY, 1), (b'', 0))
        self.assertEqual(len(launcher.calls), 2)
        self.assertEqual(len(pauses), 1)
        self.assertEqual(result['wrapperExitCode'], 1)
        self.assertEqual(result['failureCategories'], ['dependency_resolution'])
        self.assertEqual((result['attempts'], result['retryReason']), (2, 'dependency_resolution'))
        annotation = diagnostic.annotation_text(result, 1, True)
        self.assertTrue(annotation.startswith('::error '))
        self.assertIn('dependency_resolution', annotation)
        self.assertEqual(annotation.count('\n'), 1)

    def test_retry_then_compile_error_is_red_and_keeps_second_categories(self):
        compile_error = b'> Compilation failed; see the compiler error output for details.\n'
        result, launcher, _ = self.assemble((DEPENDENCY, 1), (compile_error, 1))
        self.assertEqual(len(launcher.calls), 2)
        self.assertEqual(result['wrapperExitCode'], 1)
        self.assertEqual(result['failureCategories'], ['java_compile'])
        self.assertEqual(result['retryReason'], 'dependency_resolution')

    def test_compile_errors_and_other_signals_are_never_retried(self):
        never = [
            b'> Compilation failed; see the compiler error output for details.\n',
            b'> A failure occurred while executing org.jetbrains.kotlin.compilerRunner.X\n',
            b'R8: Compilation failed to complete\n',
            b'Android resource linking failed\n',
            b'Lint found fatal errors while assembling a release target.\n',
            b'Unrecognized failure\n',
            # Dependency signal mixed with a compile error or any failed task.
            DEPENDENCY + b'> Compilation failed; see the compiler error output for details.\n',
            DEPENDENCY + b"Execution failed for task ':app:checkDebugAarMetadata'.\n",
            DEPENDENCY + b'> Task :private:custom FAILED\n',
            DEPENDENCY + b'java.io.IOException: No space left on device\n',
        ]
        for content in never:
            result, launcher, pauses = self.assemble((content, 1), (b'', 0))
            self.assertEqual(len(launcher.calls), 1, content)
            self.assertEqual(pauses, [])
            self.assertEqual(result['wrapperExitCode'], 1)
            self.assertEqual((result['attempts'], result['retryReason']), (1, None))

    def test_dependency_signal_with_other_exit_or_incomplete_capture_is_not_retried(self):
        for code in [2, 137, 143]:
            _, launcher, _ = self.assemble((DEPENDENCY, code), (b'', 0))
            self.assertEqual(len(launcher.calls), 1)
        with patch.object(diagnostic, 'MAX_CAPTURE_BYTES', 8):
            result, launcher, _ = self.assemble((DEPENDENCY, 1), (b'', 0))
        self.assertEqual(result['diagnosticStatus'], 'output_limit_refused')
        self.assertEqual(len(launcher.calls), 1)
        result, launcher, _ = self.assemble((DEPENDENCY + b'\x1b[31m', 1), (b'', 0))
        self.assertEqual(result['diagnosticStatus'], 'text_format_refused')
        self.assertEqual(len(launcher.calls), 1)

    def test_success_and_refused_context_are_single_attempt(self):
        result, launcher, pauses = self.assemble((b'', 0))
        self.assertEqual((len(launcher.calls), pauses, result['attempts']), (1, [], 1))
        self.assertIsNone(diagnostic.annotation_text(result, 0, True))
        launcher = Mock()
        refused = diagnostic.run_assembly(Path('/fixture'), 'secret', launcher, Mock())
        launcher.assert_not_called()
        self.assertEqual(refused['attempts'], 1)

    def test_retry_reason_is_strict_on_types(self):
        clean, _, _ = self.assemble((DEPENDENCY, 1), (DEPENDENCY, 1))
        first = {**clean, 'attempts': 1, 'retryReason': None}
        self.assertEqual(diagnostic.retry_reason(first), 'dependency_resolution')
        for mutation in [{'gradleExitCode': True}, {'compilerStarted': 1},
                         {'unrecognizedFailedTask': True}, {'failedTasks': [':app:assembleDebug']},
                         {'failureCategories': ['dependency_resolution', 'manifest']},
                         {'diagnosticStatus': 'collection_failed'}]:
            self.assertIsNone(diagnostic.retry_reason({**first, **mutation}))
        self.assertIsNone(diagnostic.retry_reason(None))

    def test_summary_is_closed_even_when_raw_output_held_secrets(self):
        raw = (b'> Could not resolve all files for configuration fakeCredentialCanary.\n'
               b'https://secret.invalid/repo Authorization: Bearer fakeToken\n')
        result, _, _ = self.assemble((raw, 1), (raw, 1))
        text = diagnostic.summary_text(result, 1, True) + diagnostic.annotation_text(result, 1, True)
        for canary in ['fakeCredentialCanary', 'secret.invalid', 'fakeToken', 'Authorization']:
            self.assertNotIn(canary, text)

    def test_summary_refuses_open_document(self):
        clean, _, _ = self.assemble((b'', 0))
        for mutation in [{'variant': '`injected`'}, {'failureCategories': ['## injected']}]:
            with self.assertRaises(ValueError):
                diagnostic.summary_text({**clean, **mutation}, 0, True)

    def test_main_writes_summary_and_annotation_and_keeps_exit(self):
        for runs, expected_exit, marker in [
                (((DEPENDENCY, 1), (b'', 0)), 0, '::warning '),
                (((DEPENDENCY, 1), (DEPENDENCY, 1)), 1, '::error '),
                (((b'> Compilation failed; see the compiler error output for details.\n', 1),), 1, '::error ')]:
            launcher = SequenceLauncher(*runs)
            with tempfile.TemporaryDirectory() as temp:
                summary_file = Path(temp) / 'summary.md'
                env = {'CI': 'true', 'NATIVE_RECETTE': '1', 'NATIVE_RECETTE_VARIANT': 'optimized',
                       'GITHUB_OUTPUT': str(Path(temp) / 'out'), 'GITHUB_STEP_SUMMARY': str(summary_file)}
                stdout = io.StringIO()
                real = diagnostic.run_compiler
                with patch.dict(os.environ, env, clear=True), patch.object(diagnostic.sys, 'argv', ['diagnostic']), \
                     patch.object(diagnostic, 'run_compiler', lambda root, variant, _l=None: real(root, variant, launcher)), \
                     patch.object(diagnostic, 'write_closed'), contextlib.redirect_stdout(stdout):
                    self.assertEqual(diagnostic.main(pause=lambda _s: None), expected_exit)
                self.assertTrue(stdout.getvalue().startswith(marker))
                self.assertEqual(stdout.getvalue().count('\n'), 1)
                summary = summary_file.read_text(encoding='utf-8')
                self.assertIn('variante `optimized`', summary)
                self.assertIn('- Tentatives : ' + str(len(runs)), summary)

    def test_second_attempt_without_gradle_code_is_announced_as_error(self):
        class WaitFails(MockProcess):
            def wait(self):
                raise OSError('fakeCredentialCanary')
        for second, status in [(OSError('fakeCredentialCanary'), 'launch_failed'),
                               (WaitFails(b'', 0), 'collection_failed')]:
            result, launcher, _ = self.assemble((DEPENDENCY, 1), second)
            self.assertEqual(len(launcher.calls), 2)
            self.assertEqual(result['diagnosticStatus'], status)
            self.assertIsNone(result['gradleExitCode'])
            self.assertEqual(result['assemblyResult'], 'unknown')
            self.assertEqual(result['wrapperExitCode'], 1)
            self.assertEqual(result['retryReason'], 'dependency_resolution')
            annotation = diagnostic.annotation_text(result, result['wrapperExitCode'], True)
            self.assertTrue(annotation.startswith('::error '), annotation)
            self.assertNotIn('réussi', annotation)
            self.assertIn('statut ' + status, annotation)
            self.assertIn('code Gradle inconnu', annotation)
            self.assertNotIn('fakeCredentialCanary', annotation)
            summary = diagnostic.summary_text(result, 1, True)
            self.assertIn('inconnu (code Gradle inconnu)', summary)
            self.assertIn('- Code de sortie de l’étape : 1 (rouge)', summary)

    def test_success_is_announced_only_with_exit_zero_and_written_artifact(self):
        result, _, _ = self.assemble((DEPENDENCY, 1), (b'', 0))
        for exit_status, written in [(1, False), (1, True), (0, False)]:
            annotation = diagnostic.annotation_text(result, exit_status, written)
            self.assertTrue(annotation.startswith('::error '), (exit_status, written))
            self.assertNotIn('réussi', annotation)
        plain, _, _ = self.assemble((b'', 0))
        self.assertTrue(diagnostic.annotation_text(plain, 1, False).startswith('::error '))
        for bad in [(-1, True), (256, True), (True, True), (0, 'oui')]:
            with self.assertRaises(ValueError):
                diagnostic.annotation_text(result, *bad)

    def test_failed_assembly_is_implied_by_exit_one(self):
        # Why retry_reason does not test assemblyResult: every closed document
        # with gradleExitCode 1 is 'failed', whatever its status or content.
        for status in sorted(diagnostic.STATUSES):
            self.assertEqual(diagnostic.closed_document('debug', True, 1, status)['assemblyResult'], 'failed')
        for content in [b'', DEPENDENCY, b'\xff', b'BUILD SUCCESSFUL\n']:
            result, _, _ = self.assemble((content, 1), (content, 1))
            self.assertEqual(result['assemblyResult'], 'failed')

    def test_artifact_write_error_after_retry_success_is_announced_red(self):
        launcher = SequenceLauncher((DEPENDENCY, 1), (b'', 0))
        with tempfile.TemporaryDirectory() as temp:
            summary_file = Path(temp) / 'summary.md'
            gh_output = Path(temp) / 'out'
            env = {'CI': 'true', 'NATIVE_RECETTE': '1', 'NATIVE_RECETTE_VARIANT': 'debug',
                   'GITHUB_OUTPUT': str(gh_output), 'GITHUB_STEP_SUMMARY': str(summary_file)}
            stdout = io.StringIO()
            real = diagnostic.run_compiler
            with patch.dict(os.environ, env, clear=True), patch.object(diagnostic.sys, 'argv', ['diagnostic']), \
                 patch.object(diagnostic, 'run_compiler', lambda root, variant, _l=None: real(root, variant, launcher)), \
                 patch.object(diagnostic, 'write_closed', side_effect=ValueError('secret')), \
                 contextlib.redirect_stdout(stdout):
                self.assertEqual(diagnostic.main(pause=lambda _s: None), 1)
            self.assertFalse(gh_output.exists())
            annotation = stdout.getvalue()
            self.assertTrue(annotation.startswith('::error '), annotation)
            self.assertNotIn('réussi', annotation)
            self.assertIn('diagnostic fermé non écrit', annotation)
            self.assertIn('code de sortie 1', annotation)
            summary = summary_file.read_text(encoding='utf-8')
            self.assertIn('- Diagnostic fermé écrit pour l’artefact : non', summary)
            self.assertIn('- Code de sortie de l’étape : 1 (rouge)', summary)

    def test_summary_write_error_never_changes_exit(self):
        launcher = SequenceLauncher((b'', 0))
        with tempfile.TemporaryDirectory() as temp:
            env = {'CI': 'true', 'NATIVE_RECETTE': '1', 'NATIVE_RECETTE_VARIANT': 'debug',
                   'GITHUB_OUTPUT': str(Path(temp) / 'out'),
                   'GITHUB_STEP_SUMMARY': str(Path(temp) / 'missing-dir' / 'summary.md')}
            real = diagnostic.run_compiler
            with patch.dict(os.environ, env, clear=True), patch.object(diagnostic.sys, 'argv', ['diagnostic']), \
                 patch.object(diagnostic, 'run_compiler', lambda root, variant, _l=None: real(root, variant, launcher)), \
                 patch.object(diagnostic, 'write_closed'):
                self.assertEqual(diagnostic.main(pause=lambda _s: None), 0)



GRADLE_502 = (b"FAILURE: Build failed with an exception.\n\n* What went wrong:\n"
              b"Could not resolve all files for configuration ':classpath'.\n"
              b"   > Could not resolve com.android.tools.build:gradle:8.13.0.\n"
              b"     Required by:\n         project :private-plugin\n"
              b"      > Could not get resource 'https://dl.google.com/dl/android/maven2/com/android/tools/build/gradle/8.13.0/gradle-8.13.0.pom'.\n"
              b"         > Could not GET 'https://dl.google.com/dl/android/maven2/com/android/tools/build/gradle/8.13.0/gradle-8.13.0.pom'. "
              b"Received status code 502 from server: Bad Gateway\n")


class TransferLabelTests(unittest.TestCase):
    def classify(self, content, code=1, variant='optimized'):
        result = diagnostic.classify(bytearray(content), variant, code)
        encoded = diagnostic.encode_closed(result)
        return result, encoded

    def test_google_maven_502_is_labelled_without_url_or_coordinates(self):
        result, encoded = self.classify(GRADLE_502)
        self.assertEqual(result['failureCategories'], ['dependency_resolution'])
        self.assertEqual(result['transferRepositories'], ['google_maven'])
        self.assertEqual(result['transferErrors'], ['http_5xx'])
        for raw in [b'dl.google.com', b'com.android.tools', b'private-plugin', b'Bad Gateway', b'502']:
            self.assertNotIn(raw, encoded)
        # The labels never change the retry decision.
        self.assertEqual(diagnostic.retry_reason(result), 'dependency_resolution')

    def test_each_declared_host_maps_to_its_fixed_label(self):
        for host, label in diagnostic.REPOSITORY_HOSTS.items():
            for line in ["> Could not GET 'https://" + host + "/m2/a/b/1/b-1.pom'.",
                         "> Could not HEAD 'https://" + host + ":443/a.jar'.",
                         "Could not get resource 'https://" + host + "/x.pom'.",
                         "> Connect to " + host + ":443 [" + host + "/192.0.2.1] failed: Connect timed out"]:
                result, _ = self.classify(line.encode())
                self.assertEqual(result['transferRepositories'], [label], line)

    def test_connection_failures_name_both_repository_and_error(self):
        for line, repository, error in [
                (b'> Connect to repo.maven.apache.org:443 [repo.maven.apache.org/192.0.2.1] failed: Connection timed out',
                 'maven_central', 'timeout'),
                (b'> Connect to plugins.gradle.org:443 [plugins.gradle.org/192.0.2.1] failed: Connection refused',
                 'gradle_plugin_portal', 'connection_refused')]:
            result, encoded = self.classify(line)
            self.assertEqual((result['transferRepositories'], result['transferErrors']), ([repository], [error]))
            self.assertNotIn(b'192.0.2.1', encoded)

    def test_wrapper_download_failure_names_the_distribution(self):
        raw = (b'Downloading https://services.gradle.org/distributions/gradle-8.14.5-all.zip\n'
               b'Exception in thread "main" java.io.IOException: Server returned HTTP response code: 502 '
               b'for URL: https://services.gradle.org/distributions/gradle-8.14.5-all.zip\n')
        result, encoded = self.classify(raw)
        self.assertEqual(result['transferRepositories'], ['gradle_distribution'])
        self.assertEqual(result['transferErrors'], ['http_5xx'])
        self.assertEqual(result['failureCategories'], ['unclassified_failure'])
        self.assertIsNone(diagnostic.retry_reason(result))
        self.assertNotIn(b'services.gradle.org', encoded)

    def test_not_found_requires_a_complete_coordinate_line(self):
        for line in [b'Could not find a valid installation.', b'> Could not find androidx.a:b:1.0. extra',
                     b'Could not find method implementation() for arguments']:
            result, _ = self.classify(line)
            self.assertEqual(result['transferErrors'], [], line)

    def test_empty_lists_use_the_right_agreement(self):
        result, _ = self.classify(b'Unrecognized failure\n')
        summary = diagnostic.summary_text(result, 1, True)
        self.assertIn('- Dépôts nommés par une erreur de téléchargement : aucun\n', summary)
        self.assertIn('- Erreurs de transfert observées : aucune\n', summary)

    def test_unknown_host_is_other_and_never_serialized(self):
        result, encoded = self.classify(b"> Could not GET 'https://fakecredentialcanary.invalid/a.pom'. Received status code 418 from server\n")
        self.assertEqual(result['transferRepositories'], ['other_host'])
        self.assertEqual(result['transferErrors'], ['http_other'])
        self.assertNotIn(b'fakecredentialcanary', encoded)

    def test_status_and_network_error_labels(self):
        fixtures = {
            b'Received status code 503 from server: Service Unavailable': ['http_5xx'],
            b'Received status code 429 from server: Too Many Requests': ['http_429'],
            b'Received status code 404 from server: Not Found': ['http_404'],
            b'Received status code 401 from server': ['http_auth'],
            b'Received status code 403 from server': ['http_auth'],
            b'> Read timed out': ['timeout'],
            b'java.net.SocketTimeoutException: secret': ['timeout'],
            b'> Connection reset': ['connection_reset'],
            b'> Remote host terminated the handshake': ['tls_handshake'],
            b'> repo.maven.apache.org: Temporary failure in name resolution': ['dns'],
            b'java.net.UnknownHostException: secret': ['dns'],
            b'> Connect to repo.maven.apache.org:443 [repo.maven.apache.org/192.0.2.1] failed: Connection timed out': ['timeout'],
            b'> Connect to dl.google.com:443 [dl.google.com/192.0.2.1] failed: Connection refused': ['connection_refused'],
            b'> Could not find androidx.secret:artifact:1.2.3.': ['http_404'],
            b'Could not find com.example.secret:lib.': ['http_404'],
            b'Exception in thread "main" java.io.IOException: Server returned HTTP response code: 503 for URL: https://services.gradle.org/secret.zip': ['http_5xx'],
        }
        for content, expected in fixtures.items():
            result, encoded = self.classify(content)
            self.assertEqual(result['transferErrors'], expected, content)
            self.assertNotIn(b'secret', encoded)

    def test_labels_only_on_complete_failure(self):
        result, _ = self.classify(GRADLE_502, code=0)
        self.assertEqual((result['transferRepositories'], result['transferErrors']), ([], []))
        with patch.object(diagnostic, 'MAX_CAPTURE_BYTES', 8):
            process = MockProcess(GRADLE_502, 1)
            result = diagnostic.run_compiler(Path('/fixture'), 'debug', Mock(return_value=process))
        self.assertEqual((result['transferRepositories'], result['transferErrors']), ([], []))

    def test_schema_rejects_open_transfer_labels_and_stays_bounded(self):
        clean, _ = self.classify(GRADLE_502)
        for mutation in [{'transferRepositories': ['dl.google.com']}, {'transferErrors': ['502']},
                         {'transferErrors': ['http_5xx', 'http_5xx']}, {'transferRepositories': 'google_maven'}]:
            with self.assertRaises(ValueError):
                diagnostic.encode_closed({**clean, **mutation})
        for variant in diagnostic.COMMANDS:
            value = diagnostic.closed_document(variant, True, 255, 'complete', diagnostic.CATEGORIES,
                                               diagnostic.TASKS[variant], True,
                                               diagnostic.REPOSITORIES, diagnostic.TRANSFER_ERRORS)
            self.assertLessEqual(len(diagnostic.encode_closed(value)), diagnostic.MAX_JSON_BYTES)

    def test_summary_and_annotation_carry_the_labels(self):
        launcher = SequenceLauncher((GRADLE_502, 1), (GRADLE_502, 1))
        result = diagnostic.run_assembly(Path('/fixture'), 'optimized', launcher, lambda _s: None)
        summary = diagnostic.summary_text(result, 1, True)
        self.assertIn('- Dépôts nommés par une erreur de téléchargement : `google_maven`', summary)
        self.assertIn('- Erreurs de transfert observées : `http_5xx`', summary)
        annotation = diagnostic.annotation_text(result, 1, True)
        self.assertIn('dépôts : google_maven ; erreurs de transfert : http_5xx', annotation)
        self.assertNotIn('dl.google.com', summary + annotation)


if __name__ == '__main__':
    unittest.main()
