import unittest
from policy import evaluate


class LicenseTests(unittest.TestCase):
    def test_choices(self):
        self.assertTrue(evaluate("MIT OR GPL-3.0-only", True))
        self.assertTrue(evaluate("MIT AND (Apache-2.0 OR LGPL-2.1-or-later)", True))
        self.assertFalse(evaluate("Apache-2.0 AND (AGPL-3.0-or-later OR SSPL-1.0)", True))
        self.assertTrue(evaluate("MIT OR GPL-3.0-only AND BSD-2-Clause"))
        self.assertFalse(evaluate("MIT WITH unknown", True))
        self.assertTrue(evaluate("MPL-2.0", True))
        for term in ["MPL-2.0", "CC-BY-4.0", "LicenseRef-unknown", "UNLICENSED", "GPL-3.0-only", "CC-BY-NC-4.0"]:
            self.assertFalse(evaluate(term))
        for invalid in ["", "MIT AND", "(MIT", "MIT BAD", "OR", "MIT OR (GPL"]:
            with self.assertRaises(ValueError):
                evaluate(invalid, True)


if __name__ == "__main__":
    unittest.main()
