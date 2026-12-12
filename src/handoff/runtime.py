"""Settings a hand-off command needs before it talks to Drupal."""

import os
import shutil
import subprocess
from pathlib import Path

from dotenv import load_dotenv

_PROJECT_ROOT = Path(__file__).resolve().parents[2]


def prepare_environment() -> None:
    """Load the project's settings for a hand-off run.

    An agent's shell has none of what ``start.sh`` / ``start.ps1`` export,
    so this loads ``.env`` from the project root and, when ``MKCERT_CA`` is
    unset, asks mkcert where its CA lives so the DDEV certificate verifies.
    Values already in the environment win.
    """
    load_dotenv(_PROJECT_ROOT / ".env", override=False)
    if os.environ.get("MKCERT_CA"):
        return
    mkcert = shutil.which("mkcert")
    if mkcert is None:
        return
    try:
        caroot = subprocess.run(
            [mkcert, "-CAROOT"], capture_output=True, text=True, check=True, timeout=10
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return
    ca_file = Path(caroot) / "rootCA.pem"
    if caroot and ca_file.is_file():
        os.environ["MKCERT_CA"] = str(ca_file)
