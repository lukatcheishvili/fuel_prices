"""Build aws/function.zip: lambda_function.py + openpyxl (pinned with hashes). Run: python aws/build.py"""
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
BUILD = HERE / "build"
shutil.rmtree(BUILD, ignore_errors=True)
subprocess.run([sys.executable, "-m", "pip", "install", "--require-hashes", "--no-compile", "--quiet",
                "-r", str(HERE.parent / "scripts" / "requirements.txt"), "--target", str(BUILD)], check=True)
shutil.copy(HERE / "lambda_function.py", BUILD)
# Python's zipfile writes "/" paths (PowerShell's Compress-Archive writes "\", which breaks on Linux).
with zipfile.ZipFile(HERE / "function.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(BUILD.rglob("*")):
        if f.is_file():
            z.write(f, f.relative_to(BUILD).as_posix())
print(f"Wrote aws/function.zip ({(HERE / 'function.zip').stat().st_size // 1024} KB)")
