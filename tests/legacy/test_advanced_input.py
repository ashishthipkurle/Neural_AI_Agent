
import importlib
import sys
import unittest
from unittest.mock import MagicMock, patch


class TestHumanLikeInputController(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._mod_patcher = patch.dict(
            sys.modules,
            {
                "pyautogui": MagicMock(),
                "numpy": MagicMock(),
                "scipy": MagicMock(),
                "scipy.interpolate": MagicMock(),
            },
        )
        cls._mod_patcher.start()
        import pyautogui
        pyautogui.size.return_value = (1920, 1080)
        pyautogui.position.return_value = (0, 0)
        import agent.tools.advanced_input as mod
        importlib.reload(mod)
        cls._mod = mod

    @classmethod
    def tearDownClass(cls):
        cls._mod_patcher.stop()

    def setUp(self):
        self.controller = self._mod.HumanLikeInputController()

    def test_init(self):
        self.assertIsNotNone(self.controller)

    def test_move_mouse_human_calls(self):
        with patch.dict(
            sys.modules,
            {
                "pyautogui": self._mod_patcher.values["pyautogui"],
                "numpy": self._mod_patcher.values["numpy"],
                "scipy": self._mod_patcher.values["scipy"],
                "scipy.interpolate": self._mod_patcher.values["scipy.interpolate"],
            },
        ):
            import numpy
            numpy.linspace.return_value = [0, 1]
            numpy.array.return_value = MagicMock()
            self.controller.move_mouse_human(100, 100)

    def test_type_text_calls(self):
        with patch.dict(sys.modules, {"pyautogui": self._mod_patcher.values["pyautogui"]}):
            import pyautogui
            self.controller.type_text_human("test")
            self.assertTrue(pyautogui.write.called)


if __name__ == '__main__':
    unittest.main()
