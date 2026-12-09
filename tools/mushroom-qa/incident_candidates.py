"""Isolated repository candidates and verified pull-request handoffs."""

from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from incidents import read_packet
from supervisor import write_json

GIT = ["/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false"]
CHECK_FILE = ".qa-incident-check.json"
REVISION = re.compile(r"[0-9a-f]{40}")
INCIDENT_ID = re.compile(r"[0-9a-f]{16}")
SOURCE_REFS = {
    "Switch · Bedrock": "codex/switch-death-screen-recovery",
    "Mac · Bedrock": "codex/mac-bedrock-ocr",
    "Windows · Bedrock server": "codex/background-bedrock-lane",
    "Mac · Java": "codex/antigravity-mushroom-recovery",
    "Windows · Java": "codex/antigravity-mushroom-recovery",
}
LIVE_ADAPTERS = {
    "Switch · Bedrock": ("switch-supervisor/source", "tools/playtest-harness/switch", "lane_supervisor.py"),
    "Mac · Bedrock": ("mac-bedrock", "tools/mushroom-qa/mac-bedrock", "runner.py"),
    "Windows · Bedrock server": ("background-bedrock", "tools/mushroom-qa/background-bedrock", "runner.py"),
}


def git(directory, *args, **options):
    return subprocess.run([*GIT, "-C", str(directory), *args], capture_output=True,
                          timeout=90, check=True, **options)


def live_source(home, repo, platform, head, pool):
    if platform.endswith(" · Java"):
        lane = platform.split(" · ", 1)[0].lower()
        revision = (pool.get(lane) or {}).get("latest_revision", "")
        if isinstance(revision, str) and re.fullmatch(r"[0-9a-f]{7,40}", revision):
            with suppress(subprocess.CalledProcessError):
                checked = git(repo, "rev-parse", "--verify", f"{revision}^{{commit}}", text=True).stdout.strip()
                return checked, "running pool snapshot"
        return None
    runtime, adapter, entry = LIVE_ADAPTERS[platform]
    source = home.parent / runtime
    if not (source / entry).is_file():
        return None
    paths = [path for path in sorted(source.glob("*.py")) if not path.name.startswith("test_")]
    with suppress(OSError, subprocess.CalledProcessError):
        if all(path.read_bytes() == git(repo, "show", f"{head}:{adapter}/{path.name}").stdout for path in paths):
            return head, "installed adapter matches integration HEAD"
    return None


def stage_sources(home, repo):
    """Copy pinned revisions to a QA-owned Git store, without exposing the live checkout."""
    sources = home / "incident-sources"
    sources.mkdir(exist_ok=True)
    mirror = sources / "repo.git"
    if not mirror.exists():
        git(sources, "init", "--bare", "--quiet", mirror.name)
    fallback = git(repo, "rev-parse", "--verify", "HEAD", text=True).stdout.strip()
    git(mirror, "fetch", "--quiet", "--no-tags", str(repo), f"+{fallback}:refs/qa/installed-application")
    base_ref = default_remote_branch(repo)
    pool = read_packet(home.parent / "dads-beast/pool-state.json")
    result = {}
    for platform, ref in SOURCE_REFS.items():
        deployed = live_source(home, repo, platform, fallback, pool)
        revision, source_ref = deployed or (fallback, "HEAD")
        if deployed is None:
            with suppress(subprocess.CalledProcessError):
                revision = git(repo, "rev-parse", "--verify", f"{ref}^{{commit}}", text=True).stdout.strip()
                source_ref = ref
        destination = "refs/qa/" + platform.lower().replace(" · ", "-").replace(" ", "-")
        git(mirror, "fetch", "--quiet", "--no-tags", str(repo), f"+{revision}:{destination}")
        result[platform] = {"revision": revision, "ref": source_ref, "ref_in_store": destination,
                            "integration_ref": base_ref}
    manifest = sources / "revisions.json"
    if result != read_packet(manifest):
        write_json(manifest, result)


def default_remote_branch(repo):
    with suppress(subprocess.CalledProcessError):
        ref = git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", text=True).stdout.strip()
        return ref.removeprefix("refs/remotes/origin/")
    return None


def check_plan(checkout):
    manifest = checkout / CHECK_FILE
    if manifest.is_symlink() or not manifest.is_file() or manifest.stat().st_size > 8_192:
        return None
    plan = read_packet(manifest)
    test, expected = plan.get("test"), plan.get("failure")
    if not isinstance(test, str) or not isinstance(expected, str) or not 8 <= len(expected.strip()) <= 200:
        return None
    path = Path(test)
    if path.is_absolute() or ".." in path.parts or str(path) != test:
        return None
    absolute = checkout / path
    if not absolute.is_file() or absolute.resolve() != absolute:
        return None
    if path.suffix == ".py" and path.name.startswith("test_"):
        return path, expected.strip(), "python"
    if re.search(r"\.test\.(?:js|mjs|cjs)$", path.name):
        return path, expected.strip(), "node"
    return None


def replay_check(home, root, checkout, test, runner):
    """Run only the coordinator-selected entry point inside the disposable root."""
    scratch = Path(tempfile.mkdtemp(prefix="replay-", dir=root))
    env = {"PATH": "/usr/bin:/bin", "HOME": str(scratch), "TMPDIR": str(scratch),
           "PYTHONDONTWRITEBYTECODE": "1", "GIT_CONFIG_NOSYSTEM": "1"}
    permissions = ""
    if runner == "python":
        args = ["/usr/bin/python3", "-m", "unittest", "discover", "-s", str(test.parent), "-p", test.name]
        vendor = home / "switch-supervisor/vendor"
        if test.parts[:3] == ("tools", "playtest-harness", "switch") and vendor.is_dir():
            env["PYTHONPATH"] = str(vendor)
            permissions += f" (allow file-read* (subpath {json.dumps(str(vendor))}))"
    else:
        node = home / "mac-runtime/bin/node"
        if not node.is_file():
            system_node = shutil.which("node")
            if not system_node:
                raise OSError("Node is unavailable for isolated candidate verification")
            node = Path(system_node)
        node = node.resolve()
        permissions += f" (allow file-read* (literal {json.dumps(str(node))}))"
        args = [str(node), "--test", str(test)]
    profile = ("(version 1) (allow default) (deny network*) (deny file-write*) "
               f"(deny file-read* (subpath {json.dumps(str(Path.home()))})) "
               f"(allow file-write* (subpath {json.dumps(str(scratch))}))" + permissions)
    return subprocess.run(["/usr/bin/sandbox-exec", "-p", profile, *args], cwd=checkout, env=env,
                          capture_output=True, timeout=190)


def write_artifact(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as pending:
        pending.write(data)
    os.replace(pending.name, path)


def produce_candidate(home, item, receipt, implement, log):
    """Verify the candidate from its pinned base and retain a draft handoff."""
    sources = home / "meta-supervisor/incident-sources"
    installed = read_packet(sources / "revisions.json").get(item["platform"], {})
    revision = installed.get("revision", "")
    ref = installed.get("ref_in_store")
    if not INCIDENT_ID.fullmatch(item["id"]):
        raise ValueError("Invalid incident ID")
    native = item.get('latest', {}).get('native_trial') or {}
    if native.get('recipe') == 'java-feeding-v1' and item['platform'] in ('Mac · Java', 'Windows · Java'):
        revision = native.get('revision', '')
        ref = "refs/qa/installed-application"
    if item.get('latest', {}).get('campaign_coach') is True:
        revision = item['latest'].get('revision', '')
        ref = "refs/qa/campaign-comparison"
        if REVISION.fullmatch(revision) and (sources / "repo.git").is_dir():
            try:
                pinned = git(sources / "repo.git", "rev-parse", "--verify", ref, text=True).stdout.strip()
            except subprocess.CalledProcessError:
                pinned = None
            if pinned != revision:
                return {"state": "candidate unavailable", "reason": "The campaign comparison revision is not staged"}
    if not REVISION.fullmatch(revision) or not ref or not (sources / "repo.git").is_dir():
        return {"state": "candidate unavailable", "reason": "Pinned repository source is unavailable"}
    with tempfile.TemporaryDirectory(prefix="mushroom-incident-worktree-") as directory:
        root = Path(directory).resolve()
        mirror, checkout, baseline = (root / name for name in ("repo.git", "candidate", "baseline"))
        git(root, "init", "--bare", "--quiet", str(mirror))
        git(mirror, "fetch", "--quiet", "--no-tags", str(sources / "repo.git"), revision)
        git(mirror, "worktree", "add", "--quiet", "--detach", str(checkout), revision)
        link = (checkout / ".git").read_bytes()
        log("Opened a disposable worktree of the pinned repository")
        error = implement(checkout, root)
        if error:
            return {"state": "candidate deferred", "reason": f"Isolated QA implementation {error}", "revision": revision}
        if (checkout / ".git").is_symlink() or (checkout / ".git").read_bytes() != link:
            return {"state": "candidate discarded", "reason": "The candidate changed its Git worktree metadata"}
        if git(checkout, "rev-parse", "HEAD", text=True).stdout.strip() != revision:
            return {"state": "candidate discarded", "reason": "The candidate moved off the pinned base"}
        plan = check_plan(checkout)
        if plan is None:
            return {"state": "investigated", "reason": "No supported red/green check was submitted", "revision": revision}
        test, expected, runner = plan
        (checkout / CHECK_FILE).unlink()
        git(checkout, "add", "--all")
        names = git(checkout, "diff", "--cached", "--name-only", "-z").stdout.decode().split("\0")[:-1]
        if str(test) not in names or len(names) < 2:
            return {"state": "candidate unverified", "reason": "The patch needs a changed regression and a fix", "revision": revision}
        patch = git(checkout, "diff", "--cached", "--binary", "--no-ext-diff").stdout
        if len(patch) > 120_000:
            return {"state": "candidate discarded", "reason": "The candidate exceeded the bounded patch size", "revision": revision}
        git(mirror, "worktree", "add", "--quiet", "--detach", str(baseline), revision)
        (baseline / test).parent.mkdir(parents=True, exist_ok=True)
        if (baseline / test).resolve() != baseline / test:
            return {"state": "candidate discarded", "reason": "The regression path has a symlink in the pinned revision"}
        shutil.copyfile(checkout / test, baseline / test)
        log("Reproducing the reported assertion on the pinned base")
        red = replay_check(home, root, baseline, test, runner)
        output = red.stdout + red.stderr
        write_artifact(receipt.with_suffix(".baseline.log"), output)
        if red.returncode != 1 or expected.encode() not in output or b"AssertionError" not in output:
            return {"state": "candidate unverified", "reason": "The pinned base did not fail at the submitted assertion",
                    "revision": revision}
        log("Rerunning the same focused check on the candidate")
        green = replay_check(home, root, checkout, test, runner)
        write_artifact(receipt.with_suffix(".candidate.log"), green.stdout + green.stderr)
        if green.returncode:
            return {"state": "candidate failed", "reason": "The candidate did not pass its regression", "revision": revision}
        branch = f"codex/qa-incident-{item['id']}"
        title = f"QA candidate for {item['scenario']}"[:160]
        git(checkout, "-c", "user.name=Mushroom QA", "-c", "user.email=qa@example.invalid", "commit", "--quiet", "-m", title)
        commit = git(checkout, "rev-parse", "HEAD", text=True).stdout.strip()
        git(checkout, "update-ref", "refs/heads/" + branch, commit)
        artifact = receipt.with_suffix(".patch")
        bundle = root / "candidate.bundle"
        git(checkout, "bundle", "create", str(bundle), "refs/heads/" + branch, "^" + revision)
        write_artifact(artifact, patch)
        write_artifact(receipt.with_suffix(".bundle"), bundle.read_bytes())
        handoff = {"title": title, "branch": branch, "base_revision": revision, "base_ref": installed.get("ref"),
                   "integration_ref": installed.get("integration_ref"),
                   "candidate_revision": commit, "patch_sha256": hashlib.sha256(patch).hexdigest(),
                   "test": str(test), "runner": runner, "baseline": "failed at the supplied assertion",
                   "candidate": "passed", "native_verification": "pending"}
        if item.get('visual_class_issue'):
            handoff.update(issue=item['visual_class_issue'],
                           pr_body=f"Refs #{item['visual_class_issue']}\n\n"
                                   f"<!-- mushroom-visual-fix:{item['scenario']} -->")
        write_json(receipt.with_suffix(".pr.json"), handoff)
        return {"state": "candidate verified offline", "reason": "The same regression failed on the base and passed on the candidate",
                "revision": revision, "artifact": artifact.name, "handoff": handoff}
