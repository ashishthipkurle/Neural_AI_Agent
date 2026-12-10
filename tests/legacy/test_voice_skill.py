
import asyncio
import importlib
import sys
import unittest
from unittest.mock import MagicMock, patch


class TestAdvancedVoiceCallSkill(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._mock_pyngrok = MagicMock()
        cls._mock_ngrok = MagicMock()
        cls._mock_ngrok.get_tunnels.return_value = []
        cls._mock_ngrok.connect.return_value = MagicMock(public_url="https://test-tunnel.ngrok.io")
        cls._mock_pyngrok.ngrok = cls._mock_ngrok
        cls._mod_patcher = patch.dict(
            sys.modules,
            {
                "twilio": MagicMock(),
                "twilio.rest": MagicMock(),
                "twilio.twiml": MagicMock(),
                "twilio.twiml.voice_response": MagicMock(),
                "pyngrok": cls._mock_pyngrok,
                "pyngrok.ngrok": cls._mock_ngrok,
            },
        )
        cls._mod_patcher.start()
        import agent.skills.voice_call.skill as mod
        importlib.reload(mod)
        cls._mod = mod

    @classmethod
    def tearDownClass(cls):
        cls._mod_patcher.stop()

    def setUp(self):
        self.mock_memory = MagicMock()
        self.mock_memory.get_user_context.return_value = "User is TestUser"
        self.mock_memory.get_relationship.return_value = {"phone_number": "+1234567890"}

        self.config = {
            'voice_calls': {
                'twilio': {
                    'account_sid': 'AC_TEST',
                    'auth_token': 'AUTH_TEST',
                    'from_number': '+0987654321'
                }
            }
        }

        self.skill = self._mod.AdvancedVoiceCallSkill(self.config, self.mock_memory)
        self.mock_client_instance = MagicMock()
        self.mock_calls = MagicMock()
        self.mock_calls.create.return_value.sid = "CA12345"
        self.mock_client_instance.calls = self.mock_calls
        self.skill.client = self.mock_client_instance

    def test_make_call_command(self):
        with patch.dict(sys.modules, {"pyngrok": self._mock_pyngrok, "pyngrok.ngrok": self._mock_ngrok}):
            result = asyncio.run(
                self.skill.execute("make_call", {"phone_number": "+1112223333", "purpose": "Testing"})
            )
        self.assertTrue(result.success)
        self.assertEqual(result.data['call_sid'], "CA12345")
        self.mock_calls.create.assert_called_once()
        _args, kwargs = self.mock_calls.create.call_args
        self.assertEqual(kwargs['to'], "+1112223333")
        self.assertEqual(kwargs['from_'], "+0987654321")

    def test_disclosure_generation(self):
        ctx = "User is Alex"
        resp = self.skill.generate_response("Hello", [], ctx, "Test purpose")
        self.assertIn("calling on behalf of", resp)

    def test_lookup_phone_by_name(self):
        with patch.dict(sys.modules, {"pyngrok": self._mock_pyngrok, "pyngrok.ngrok": self._mock_ngrok}):
            result = asyncio.run(
                self.skill.execute("make_call", {"contact_name": "John", "purpose": "Hi"})
            )
        self.assertTrue(result.success)
        _args, kwargs = self.mock_calls.create.call_args
        self.assertEqual(kwargs['to'], "+1234567890")


if __name__ == '__main__':
    unittest.main()
