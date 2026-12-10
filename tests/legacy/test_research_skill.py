
import asyncio
import importlib
import os
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, MagicMock, patch


class TestDeepResearchSkill(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._mod_patcher = patch.dict(
            sys.modules,
            {
                "duckduckgo_search": MagicMock(),
                "newspaper": MagicMock(),
            },
        )
        cls._mod_patcher.start()
        import agent.skills.research.skill as mod
        importlib.reload(mod)
        cls._mod = mod

    @classmethod
    def tearDownClass(cls):
        cls._mod_patcher.stop()

    def setUp(self):
        self.skill = self._mod.DeepResearchSkill({}, MagicMock())

    def test_can_handle(self):
        self.assertTrue(self.skill.can_handle("research AI agents") > 0.5)
        self.assertEqual(self.skill.can_handle("hello"), 0.0)

    def test_execute_flow(self):
        mock_sources = [
            {
                'title': 'Result 1',
                'url': 'https://example.com/ai',
                'domain': 'example.com',
                'snippet': 'Overview of modern AI systems.',
            }
        ]
        mock_report = {
            'canonical_topic': 'AI',
            'executive_summary': 'Executive summary for AI.',
            'key_takeaways': ['Modular architecture'],
            'sections': [{'heading': 'Overview', 'body': 'Structured findings.'}],
            'sources': mock_sources,
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            out_path = os.path.join(tmpdir, "report.md")
            with patch.object(self.skill, "_execute_search_round", new=AsyncMock(return_value=mock_sources)), \
                 patch.object(self.skill, "_synthesize_findings_async", new=AsyncMock(return_value=mock_report)), \
                 patch.object(self.skill, "generate_report", return_value=out_path):
                result = asyncio.run(
                    self.skill.execute("deep_research", {"topic": "AI", "consult_ais": False, "output_path": out_path})
                )

            self.assertTrue(result.success)
            self.assertEqual(result.data['status'], 'completed')
            self.assertEqual(result.data['report_path'], out_path)
            self.assertTrue(result.data['report_path'].endswith('.md'))


if __name__ == '__main__':
    unittest.main()
