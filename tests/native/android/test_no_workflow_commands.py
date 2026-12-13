"""Guard: the structural tests never write GitHub workflow commands to the job.

The Python and Node structural steps run in the real job; any line such as
`::error ...` or `::warning ...` printed by a test becomes an annotation on every
run (three red "context_refused" annotations on green jobs after #1248). Each
sibling Python module and the Node tests run in a child process here, and their
stdout and stderr must not contain a single workflow command line.
"""
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
# `::name ...::` (current syntax) and `##[name]` (legacy syntax) at line start.
WORKFLOW_COMMAND = re.compile(r'^\s*(?:::[A-Za-z][A-Za-z-]*(?:\s[^\n]*)?::|##\[[A-Za-z-]+(?:\s[^\]\n]*)?\])', re.M)


def commands_in(text):
    return [match.group(0).strip() for match in WORKFLOW_COMMAND.finditer(text)]


class WorkflowCommandGuardTests(unittest.TestCase):
    def test_pattern_detects_both_syntaxes_and_ignores_prose(self):
        self.assertEqual(len(commands_in('::error title=x::y\n  ::warning::z\n##[error]w\n##[error file=a;]v\n')), 4)
        self.assertEqual(commands_in('ok ::error:: inline\nC++::std\n:: not a command\n'), [])

    def test_python_structural_tests_write_no_workflow_command(self):
        modules = sorted(path.name for path in HERE.glob('test_*.py') if path.name != Path(__file__).name)
        self.assertIn('test_compiler_diagnostic.py', modules)
        env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'}
        env.pop('GITHUB_STEP_SUMMARY', None)
        for module in modules:
            result = subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', str(HERE), '-p', module],
                                    cwd=ROOT, env=env, capture_output=True, text=True, timeout=300)
            self.assertEqual(result.returncode, 0, module)
            self.assertEqual(commands_in(result.stdout + result.stderr), [], module)

    def test_node_structural_tests_write_no_workflow_command(self):
        node = shutil.which('node')
        if node is None:
            # The CI job installs Node before this step; only a bare local
            # Python environment can lack it, and then the step itself fails.
            self.skipTest('node absent')
        files = sorted(str(path) for path in HERE.glob('*.test.mjs'))
        self.assertTrue(files)
        env = {key: value for key, value in os.environ.items()
               if key != 'GITHUB_STEP_SUMMARY' and not key.startswith('NODE_TEST')}
        result = subprocess.run([node, '--test', *files], cwd=ROOT, env=env,
                                capture_output=True, text=True, timeout=300)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(commands_in(result.stdout + result.stderr), [])


if __name__ == '__main__':
    unittest.main()
