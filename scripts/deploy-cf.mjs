import { execFileSync } from "node:child_process";

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: ["inherit", "pipe", "inherit"],
  }).trim();
}

function npm(...args) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    stdio: "inherit",
    windowsHide: true,
  });
}

function checkRevision(head, ref) {
  if (git("rev-parse", "HEAD") !== head || git("status", "--porcelain"))
    throw Error("Run deploy:cf from a clean checkout of the release commit.");
  if (git("remote", "get-url", "--push", "--all", "origin") !== git("remote", "get-url", "origin"))
    throw Error("Use one origin for both fetch and push.");
  const refs = git("ls-remote", "--refs", "origin", "refs/heads/main", ref).split("\n");
  if (!refs.includes(head + "\trefs/heads/main"))
    throw Error("Push the verified commit to origin/main before releasing.");
  if (refs.some((line) => line.endsWith("\t" + ref)))
    throw Error("This release tag already exists. Choose a new tag.");
  if (git("tag", "--list", ref.slice("refs/tags/".length)))
    throw Error("A local tag already has that name. Choose a new tag.");
}

function deploy(args) {
  const date = new Date().toISOString().slice(0, 19);
  const tag = args[0] ?? "release-" + date.slice(0, 10) + "." + date.slice(11).replaceAll(":", "");
  if (args.length === 1 && tag === "--dry-run") {
    npm("run", "cf:verify");
    return;
  }
  if (args.length > 1 || !/^(?:release-[a-zA-Z0-9][a-zA-Z0-9._-]*|v\d+\.\d+\.\d+)$/.test(tag))
    throw Error("Usage: npm run deploy:cf [-- --dry-run | release-NAME | vX.Y.Z]");
  const ref = "refs/tags/" + tag;
  git("check-ref-format", ref);
  const head = git("rev-parse", "HEAD");
  checkRevision(head, ref);
  console.log("Checking", head, "for", tag);
  npm("run", "check");
  npm("test");
  npm("run", "build");
  npm("run", "cf:verify");
  checkRevision(head, ref);
  git("push", "origin", head + ":" + ref);
  console.log(
    "Pushed",
    tag,
    "for",
    head + ". Check .github/workflows/cloudflare.yml in GitHub Actions for completion.",
  );
}

try {
  deploy(process.argv.slice(2));
} catch (error) {
  if (!error.status) console.error(error.message);
  process.exitCode = 1;
}
