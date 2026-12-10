
import asyncio
import importlib
import sys
import unittest
from unittest.mock import AsyncMock, MagicMock, patch


class TestAdvancedBrowserSkill(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._mod_patcher = patch.dict(
            sys.modules,
            {
                "playwright": MagicMock(),
                "playwright.async_api": MagicMock(),
            },
        )
        cls._mod_patcher.start()
        import agent.skills.browser.skill as mod
        importlib.reload(mod)
        cls._mod = mod

    @classmethod
    def tearDownClass(cls):
        cls._mod_patcher.stop()

    def setUp(self):
        self.config = {'browser': {'headless': True}}
        self.skill = self._mod.AdvancedBrowserSkill(self.config)

        # Setup Playwright Mocks
        self.mock_page = AsyncMock()
        self.mock_page.goto = AsyncMock()
        self.mock_page.title.return_value = "Test Page"
        self.mock_page.url = "http://test.com"

        self.mock_context = AsyncMock()
        self.mock_context.new_page.return_value = self.mock_page

        self.mock_browser = AsyncMock()
        self.mock_browser.new_context.return_value = self.mock_context

        self.mock_pw = AsyncMock()
        self.mock_pw.chromium.launch.return_value = self.mock_browser

        self.skill.playwright = self.mock_pw
        self.skill.browser = self.mock_browser
        self.skill.context = self.mock_context
        self.skill.page = self.mock_page
        self.skill._loaded = True

    def test_browse_action(self):
        result = asyncio.run(self.skill.execute("browse", {"url": "http://example.com"}))
        self.assertTrue(result.success)
        self.assertEqual(result.data['title'], "Test Page")
        self.mock_page.goto.assert_called_with("http://example.com", wait_until="domcontentloaded", timeout=15000)

    def test_click_action(self):
        result = asyncio.run(self.skill.execute("click", {"selector": "#btn"}))
        self.assertTrue(result.success)
        self.mock_page.click.assert_called_with("#btn", timeout=5000)


if __name__ == '__main__':
    unittest.main()
