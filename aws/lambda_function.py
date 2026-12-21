"""AWS Lambda: the same job as .github/workflows/update-prices.yml, run from the cloud.

Downloads the latest scripts/ and data/ from GitHub, runs update_prices.py and build_history.py,
and commits the changed data files to the branch in ONE commit (GitHub then redeploys Vercel).
The scrapers are not packaged here: a fix pushed to main applies on the next run.
Only the dependencies (openpyxl) are in the zip. See aws/README.md.

Environment: REPO, BRANCH (default main), TOKEN_PARAM (SSM SecureString holding a fine-grained
GitHub token with Contents: Read and write). GITHUB_TOKEN overrides the parameter (local tests).
"""

import base64
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = os.environ.get("REPO", "lukatcheishvili/fuel_prices")
BRANCH = os.environ.get("BRANCH", "main")
TOKEN_PARAM = os.environ.get("TOKEN_PARAM", "fuel-prices_github-token")
DATA_FILES = ["data/prices.js", "data/history.js"]
# (script, time limit in seconds): the same limits as the workflow steps
SCRIPTS = [("scripts/update_prices.py", 360), ("scripts/build_history.py", 240)]


def github(token, path, body=None, accept="application/vnd.github+json"):
    req = urllib.request.Request(
        f"https://api.github.com{path}", data=body, headers={
            "Authorization": f"Bearer {token}", "Accept": accept, "User-Agent": "fuel-prices-aws",
            **({"Content-Type": "application/json"} if body else {})})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def head_sha(token):
    return github(token, f"/repos/{REPO}/commits/{BRANCH}", accept="application/vnd.github.sha").decode().strip()


def download(token, sha, work):
    """Extract scripts/ and data/ of one commit (strips the tarball's top folder)."""
    tar = tarfile.open(fileobj=io.BytesIO(github(token, f"/repos/{REPO}/tarball/{sha}")), mode="r:gz")
    members = []
    for m in tar.getmembers():
        m.name = m.name.split("/", 1)[1] if "/" in m.name else ""
        if m.name.startswith(("scripts/", "data/")):
            members.append(m)
    tar.extractall(work, members=members, filter="data")


def commit(token, sha, files, headline):
    """One commit with all changed files. The server refuses it if the branch is no longer at `sha`."""
    query = ("mutation($i: CreateCommitOnBranchInput!) "
             "{ createCommitOnBranch(input: $i) { commit { url } } }")
    variables = {"i": {
        "branch": {"repositoryNameWithOwner": REPO, "branchName": BRANCH},
        "message": {"headline": headline},
        "expectedHeadOid": sha,
        "fileChanges": {"additions": [
            {"path": p, "contents": base64.b64encode(data).decode()} for p, data in files.items()]}}}
    out = json.loads(github(token, "/graphql", json.dumps({"query": query, "variables": variables}).encode()))
    if out.get("errors"):
        raise RuntimeError(out["errors"][0]["message"])
    return out["data"]["createCommitOnBranch"]["commit"]["url"]


def handler(event=None, context=None):
    token = os.environ.get("GITHUB_TOKEN")
    if not token:
        import boto3  # in the Lambda runtime; imported here so local tests don't need it
        token = boto3.client("ssm").get_parameter(Name=TOKEN_PARAM, WithDecryption=True)["Parameter"]["Value"]

    work = Path(tempfile.mkdtemp())  # fresh folder: a warm Lambda keeps /tmp between runs
    try:
        sha = head_sha(token)
        download(token, sha, work)
        before = {p: (work / p).read_bytes() for p in DATA_FILES}

        env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
        if os.environ.get("LAMBDA_TASK_ROOT"):
            env["PYTHONPATH"] = os.environ["LAMBDA_TASK_ROOT"]  # the packaged openpyxl
        failed = []
        for script, limit in SCRIPTS:  # one failing must not stop the other (as in the workflow)
            try:
                r = subprocess.run([sys.executable, script], cwd=work, env=env, timeout=limit,
                                   capture_output=True, text=True, encoding="utf-8")
                print(r.stdout, r.stderr, sep="\n", flush=True)
                if r.returncode:
                    failed.append(f"{script} exited {r.returncode}")
            except subprocess.TimeoutExpired:
                failed.append(f"{script} timed out after {limit} s")

        changed = {p: (work / p).read_bytes() for p in DATA_FILES if (work / p).read_bytes() != before[p]}
        if not changed:
            print("No changes to commit.")
        else:
            now = datetime.now(timezone(timedelta(hours=4))).strftime("%Y-%m-%d %H:%M")  # Tbilisi, no DST
            for attempt in range(1, 4):  # main may move during the run: re-read its head and try again
                try:
                    print("Committed:", commit(token, sha, changed, f"Update fuel prices {now} (Tbilisi, AWS)"))
                    break
                except Exception as e:
                    print(f"commit attempt {attempt} failed: {e}")
                    if attempt == 3:
                        raise
                    sha = head_sha(token)
    finally:
        shutil.rmtree(work, ignore_errors=True)

    if failed:  # a red run = a person must look (same rule as the workflow)
        raise RuntimeError("; ".join(failed))
    return {"changed": sorted(changed)}


if __name__ == "__main__":
    print(handler())
