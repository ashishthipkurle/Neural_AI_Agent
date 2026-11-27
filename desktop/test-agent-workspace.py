import os
import sys
import tempfile
from pathlib import Path

# Set up fixture path
fixture_root = os.path.join(tempfile.gettempdir(), 'All Projects', 'My_Elgato_Steam_deck')
os.environ["ACTIVE_WORKSPACE_ROOT"] = fixture_root

# Ensure agent can be imported
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agent.graph.tools import ls, read, glob, get_active_workspace_root

print("Active workspace root:", get_active_workspace_root())
assert get_active_workspace_root() == fixture_root, "Must bind to fixture root"

# Test 1: ls relative path "decklink_app/lib/features"
features_listing = ls.invoke({"path": "decklink_app/lib/features"})
print("ls decklink_app/lib/features ->\n", features_listing)
assert "button_grid.dart" in features_listing, "Must list button_grid.dart"

# Test 2: read relative path "decklink_app/lib/features/button_grid.dart"
content = read.invoke({"file_path": "decklink_app/lib/features/button_grid.dart"})
print("read decklink_app/lib/features/button_grid.dart ->\n", content)
assert "Button grid feature" in content, "Must read button_grid.dart content"

# Test 3: glob in workspace
bat_files = glob.invoke({"pattern": "*.bat"})
print("glob *.bat ->\n", bat_files)
assert "update-deck.bat" in bat_files or "build-apk.bat" in bat_files, "Must find bat files"

print("\nALL AGENT WORKSPACE TESTS PASSED SUCCESSFULLY!")
