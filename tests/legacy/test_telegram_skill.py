
import asyncio
import importlib
import sys
import unittest
from unittest.mock import AsyncMock, MagicMock, patch


class TestTelegramSkill(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._mock_tg = MagicMock()
        cls._mock_tg_ext = MagicMock()
        cls._mock_tg_err = MagicMock()
        cls._mod_patcher = patch.dict(
            sys.modules,
            {
                "telegram": cls._mock_tg,
                "telegram.ext": cls._mock_tg_ext,
                "telegram.error": cls._mock_tg_err,
            },
        )
        cls._mod_patcher.start()
        import agent.skills.telegram.skill as mod
        importlib.reload(mod)
        cls._mod = mod

    @classmethod
    def tearDownClass(cls):
        cls._mod_patcher.stop()

    def setUp(self):
        self.config = {
            'telegram': {
                'bot_token': 'TEST_TOKEN',
                'chat_id': '123456'
            }
        }
        self.mock_bot = MagicMock()
        self.mock_bot.send_message = AsyncMock()
        mock_app = MagicMock()
        mock_app.bot = self.mock_bot
        self._mock_tg_ext.ApplicationBuilder.return_value.token.return_value.build.return_value = mock_app

        self.skill = self._mod.TelegramSkill(self.config)
        self.skill.bot = self.mock_bot

    def test_send_message_action(self):
        result = asyncio.run(self.skill.execute("send_message", {"text": "Hello"}))
        self.assertTrue(result.success)
        self.mock_bot.send_message.assert_called_once()
        _args, kwargs = self.mock_bot.send_message.call_args
        self.assertEqual(kwargs['text'], "Hello")
        self.assertEqual(kwargs['chat_id'], "123456")

    def test_request_approval(self):
        result = asyncio.run(
            self.skill.execute("request_approval", {"description": "Delete OS", "risk_level": "CRITICAL"})
        )
        self.assertTrue(result.success)
        self.assertFalse(result.data['approved'])
        self.mock_bot.send_message.assert_called()


if __name__ == '__main__':
    unittest.main()
