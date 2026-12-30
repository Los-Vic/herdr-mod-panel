// Cross-platform OS, filesystem, symlink/junction, Git, and Herdr CLI operations.
import { exec, home, appHome, window, writeTextFile } from "herdr";

export function isWindows() {
  const plat = window()?.platform;
  if (plat) return plat === "windows";
  const ah = appHome() || "";
  return /^[A-Za-z]:[\\/]/.test(ah) || ah.includes("\\");
}

export function isMac() {
  return window()?.platform === "macos";
}

export function normPath(p) {
  if (!p) return "";
  return String(p).replace(/\\/g, "/").replace(/\/+$/, "");
}

export function toNativePath(p) {
  if (!p) return "";
  const clean = normPath(p);
  return isWindows() ? clean.replace(/\//g, "\\") : clean;
}

export function joinPath(...parts) {
  return parts
    .filter((p) => p !== null && p !== undefined && p !== "")
    .map((p, i) => {
      const s = String(p).replace(/\\/g, "/");
      return i === 0 ? s.replace(/\/+$/, "") : s.replace(/^\/+|\/+$/g, "");
    })
    .join("/");
}

export function expandHome(inputPath) {
  const raw = String(inputPath || "").trim().replace(/\\/g, "/");
  if (!raw) return "";
  const h = normPath(home());
  if (raw === "~") return h;
  if (raw.startsWith("~/")) return h + raw.slice(1);
  return normPath(raw);
}

export function tildePath(p) {
  const clean = normPath(p);
  const h = normPath(home());
  if (!clean || !h) return clean;
  if (isWindows()) {
    if (clean.toLowerCase() === h.toLowerCase()) return "~";
    if (clean.toLowerCase().startsWith(h.toLowerCase() + "/")) return "~" + clean.slice(h.length);
    return clean;
  }
  if (clean === h) return "~";
  if (clean.startsWith(h + "/")) return "~" + clean.slice(h.length);
  return clean;
}

export function validateModName(name) {
  const s = String(name || "").trim();
  if (!s) return "Mod name cannot be empty.";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(s)) {
    return "Use letters, numbers, '.', '_' or '-' (starting with a letter/number).";
  }
  if (s === "." || s === "..") return "Invalid mod name.";
  return null;
}

// PowerShell treats curly single quotes as quote delimiters too.
function psQuote(str) {
  return "'" + String(str ?? "").replace(/['‘’‚‛]/g, "$&$&") + "'";
}

async function runPs(script, timeout = 30000) {
  const prefix = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; ";
  const res = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", prefix + script], { timeout });
  return res;
}

async function runSh(script, args = [], timeout = 30000) {
  return await exec("sh", ["-c", script, "herdr-mod-panel", ...args], { timeout });
}

export async function listModEntries(modsDir) {
  const dir = normPath(modsDir);
  if (isWindows()) {
    const nativeDir = toNativePath(dir);
    const script = `
      $root = ${psQuote(nativeDir)}
      if (-not (Test-Path -LiteralPath $root)) { Write-Output '[]'; exit 0 }
      $items = @(Get-ChildItem -LiteralPath $root -Force | Where-Object {
        $_.PSIsContainer -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)
      } | Sort-Object Name | ForEach-Object {
        $isLink = [bool](($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $_.LinkType)
        $target = $null
        if ($isLink -and $_.Target) {
          $target = if ($_.Target -is [Array]) { [string]$_.Target[0] } else { [string]$_.Target }
        }
        $resolved = $_.FullName
        $broken = $false
        if ($isLink) {
          $cand = $target
          if ($cand -and -not [IO.Path]::IsPathRooted($cand)) {
            $cand = [IO.Path]::GetFullPath([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $cand))
          }
          if ($cand -and (Test-Path -LiteralPath $cand)) {
            try { $resolved = (Resolve-Path -LiteralPath $cand).Path } catch { $resolved = $cand }
          } else {
            $resolved = if ($cand) { $cand } else { $_.FullName }
            $broken = $true
          }
        }
        $checkDir = if ($broken) { $null } else { $resolved }
        @{
          name = $_.Name
          path = $_.FullName
          isLink = $isLink
          linkType = if ($_.LinkType) { [string]$_.LinkType } else { $null }
          target = $target
          resolved = $resolved
          broken = $broken
          hasMain = [bool]($checkDir -and (Test-Path -LiteralPath (Join-Path $checkDir 'main.js')))
          hasLinkJs = [bool]($checkDir -and (Test-Path -LiteralPath (Join-Path $checkDir 'link.js')))
          hasModJson = [bool]($checkDir -and (Test-Path -LiteralPath (Join-Path $checkDir 'mod.json')))
        }
      })
      ConvertTo-Json -InputObject $items -Depth 4 -Compress
    `;
    const r = await runPs(script);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to list mods").trim());
    const parsed = JSON.parse((r.stdout || "[]").trim() || "[]");
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.map((e) => ({
      ...e,
      path: normPath(e.path),
      target: e.target ? normPath(e.target) : null,
      resolved: normPath(e.resolved),
    }));
  }

  // macOS / Linux
  const pyOrSh = `
    root="$1"
    [ -d "$root" ] || { printf '[]'; exit 0; }
    if command -v python3 >/dev/null 2>&1; then
      python3 - "$root" <<'PY'
import json, os, sys
root = sys.argv[1]
out = []
for name in sorted(os.listdir(root)):
    if name.startswith("."):
        continue
    full = os.path.join(root, name)
    is_link = os.path.islink(full)
    if not is_link and not os.path.isdir(full):
        continue
    target = os.readlink(full) if is_link else None
    resolved = os.path.realpath(full) if is_link else full
    broken = is_link and not os.path.isdir(resolved)
    check_dir = None if broken else resolved
    out.append({
        "name": name,
        "path": full,
        "isLink": is_link,
        "linkType": "SymbolicLink" if is_link else None,
        "target": target,
        "resolved": resolved,
        "broken": broken,
        "hasMain": bool(check_dir and os.path.isfile(os.path.join(check_dir, "main.js"))),
        "hasLinkJs": bool(check_dir and os.path.isfile(os.path.join(check_dir, "link.js"))),
        "hasModJson": bool(check_dir and os.path.isfile(os.path.join(check_dir, "mod.json"))),
    })
print(json.dumps(out))
PY
    else
      node -e '
        const fs = require("fs"), path = require("path");
        const root = process.argv[1];
        const out = [];
        for (const name of fs.readdirSync(root).sort()) {
          if (name.startsWith(".")) continue;
          const full = path.join(root, name);
          const lstat = fs.lstatSync(full);
          const isLink = lstat.isSymbolicLink();
          if (!isLink && !lstat.isDirectory()) continue;
          const target = isLink ? fs.readlinkSync(full) : null;
          let resolved = full, broken = false;
          if (isLink) {
            try { resolved = fs.realpathSync(full); broken = !fs.statSync(resolved).isDirectory(); }
            catch { resolved = target || full; broken = true; }
          }
          const c = broken ? null : resolved;
          out.push({
            name, path: full, isLink, linkType: isLink ? "SymbolicLink" : null,
            target, resolved, broken,
            hasMain: Boolean(c && fs.existsSync(path.join(c, "main.js"))),
            hasLinkJs: Boolean(c && fs.existsSync(path.join(c, "link.js"))),
            hasModJson: Boolean(c && fs.existsSync(path.join(c, "mod.json"))),
          });
        }
        process.stdout.write(JSON.stringify(out));
      ' "$root"
    fi
  `;
  const r = await runSh(pyOrSh, [dir]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to list mods").trim());
  const arr = JSON.parse((r.stdout || "[]").trim() || "[]");
  return arr.map((e) => ({
    ...e,
    path: normPath(e.path),
    target: e.target ? normPath(e.target) : null,
    resolved: normPath(e.resolved),
  }));
}

async function git(cwd, args, timeout = 30000) {
  const r = await exec("git", args, { cwd: toNativePath(cwd), timeout });
  return {
    ok: r.code === 0,
    code: r.code,
    out: (r.stdout || "").trim(),
    err: (r.stderr || r.stdout || "").trim(),
  };
}

export async function getGitInfo(dir) {
  const top = await git(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return null;
  const repoRoot = normPath(top.out);
  const [branchRes, remoteRes, statusRes, abRes, logRes] = await Promise.all([
    git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(repoRoot, ["remote", "get-url", "origin"]),
    git(repoRoot, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"]),
    git(repoRoot, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]),
    git(repoRoot, ["log", "-1", "--format=%h%x09%cr%x09%s"]),
  ]);

  let ahead = 0;
  let behind = 0;
  let hasUpstream = false;
  if (abRes.ok && abRes.out) {
    const parts = abRes.out.split(/\s+/);
    if (parts.length >= 2) {
      hasUpstream = true;
      ahead = Number(parts[0]) || 0;
      behind = Number(parts[1]) || 0;
    }
  }

  const dirtyLines = statusRes.ok && statusRes.out
    ? statusRes.out.split(/\r?\n/).filter(Boolean)
    : [];

  let commitHash = "";
  let commitAgo = "";
  let commitSubject = "";
  if (logRes.ok && logRes.out) {
    const [h, ago, ...rest] = logRes.out.split("\t");
    commitHash = h || "";
    commitAgo = ago || "";
    commitSubject = rest.join("\t") || "";
  }

  return {
    repoRoot,
    branch: branchRes.ok ? branchRes.out : "HEAD",
    remote: remoteRes.ok ? remoteRes.out : null,
    dirtyCount: dirtyLines.length,
    dirty: dirtyLines.length > 0,
    hasUpstream,
    ahead,
    behind,
    commitHash,
    commitAgo,
    commitSubject,
  };
}

export async function gitFetchRepo(repoRoot) {
  const r = await git(repoRoot, ["fetch", "--prune"], 60000);
  if (!r.ok) throw new Error(r.err || "git fetch failed");
  return getGitInfo(repoRoot);
}

export async function gitPullRepo(repoRoot) {
  const info = await getGitInfo(repoRoot);
  if (!info) throw new Error("Not a git repository.");
  if (info.dirty) {
    throw new Error(`Working tree has ${info.dirtyCount} uncommitted change(s). Commit or stash first.`);
  }
  const r = await git(repoRoot, ["pull", "--ff-only"], 60000);
  if (!r.ok) throw new Error(r.err || "git pull --ff-only failed");
  const next = await getGitInfo(repoRoot);
  return { output: r.out || "Already up to date.", info: next };
}

export async function ensureDir(dirPath) {
  const target = toNativePath(dirPath);
  if (isWindows()) {
    const r = await runPs(`New-Item -ItemType Directory -Path ${psQuote(target)} -Force | Out-Null`);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "mkdir failed").trim());
    return;
  }
  const r = await runSh('mkdir -p "$1"', [target]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "mkdir failed").trim());
}

export async function pathExists(p) {
  const target = toNativePath(p);
  if (isWindows()) {
    const r = await runPs(`if (Test-Path -LiteralPath ${psQuote(target)}) { Write-Output '1' } else { Write-Output '0' }`);
    return r.code === 0 && (r.stdout || "").trim() === "1";
  }
  const r = await runSh('if [ -e "$1" ] || [ -L "$1" ]; then printf 1; else printf 0; fi', [target]);
  return r.code === 0 && (r.stdout || "").trim() === "1";
}

export async function createDirLink(sourceDir, destLink) {
  const src = toNativePath(sourceDir);
  const dst = toNativePath(destLink);
  if (await pathExists(destLink)) {
    throw new Error(`Destination already exists: ${destLink}`);
  }
  if (isWindows()) {
    const script = `
      $src = ${psQuote(src)}
      $dst = ${psQuote(dst)}
      if (-not (Test-Path -LiteralPath $src -PathType Container)) {
        throw "Source directory not found: $src"
      }
      try {
        New-Item -ItemType SymbolicLink -Path $dst -Target $src -ErrorAction Stop | Out-Null
        Write-Output 'SymbolicLink'
      } catch {
        $p = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', 'mklink', '/J', $dst, $src) -NoNewWindow -Wait -PassThru
        if ($p.ExitCode -ne 0) { throw "Failed to create symlink or junction at $dst" }
        Write-Output 'Junction'
      }
    `;
    const r = await runPs(script);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to create link").trim());
    return (r.stdout || "Link").trim();
  }
  const r = await runSh('ln -s "$1" "$2"', [src, dst]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "ln -s failed").trim());
  return "SymbolicLink";
}

export async function removeModEntry(entry, { deleteSource = false } = {}) {
  const linkPath = toNativePath(entry.path);
  if (entry.isLink) {
    if (isWindows()) {
      // rmdir removes a directory symlink or junction safely without deleting target files.
      const script = `
        $p = ${psQuote(linkPath)}
        $item = Get-Item -LiteralPath $p -Force
        if (-not $item.LinkType) { throw "Refusing to unlink non-link path: $p" }
        $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', 'rmdir', $p) -NoNewWindow -Wait -PassThru
        if ($proc.ExitCode -ne 0) { throw "Failed to remove link: $p" }
      `;
      const r = await runPs(script);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to unlink mod").trim());
    } else {
      const r = await runSh('test -L "$1" && rm "$1"', [linkPath]);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to unlink mod").trim());
    }

    if (deleteSource && entry.resolved && !entry.broken) {
      const srcPath = toNativePath(entry.resolved);
      if (isWindows()) {
        const r = await runPs(`Remove-Item -LiteralPath ${psQuote(srcPath)} -Recurse -Force`);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to delete source folder").trim());
      } else {
        const r = await runSh('rm -rf "$1"', [srcPath]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to delete source folder").trim());
      }
    }
    return;
  }

  // Local non-link folder
  if (isWindows()) {
    const r = await runPs(`Remove-Item -LiteralPath ${psQuote(linkPath)} -Recurse -Force`);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to delete mod folder").trim());
  } else {
    const r = await runSh('rm -rf "$1"', [linkPath]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to delete mod folder").trim());
  }
}

export async function discoverModsInFolder(folderPath) {
  const dir = normPath(folderPath);
  if (isWindows()) {
    const script = `
      $root = ${psQuote(toNativePath(dir))}
      $found = @()
      $addIfMod = {
        param($d)
        if ((Test-Path -LiteralPath (Join-Path $d 'mod.json')) -or (Test-Path -LiteralPath (Join-Path $d 'main.js')) -or (Test-Path -LiteralPath (Join-Path $d 'link.js'))) {
          $found += @{ name = (Split-Path -Leaf $d); path = $d }
        }
      }
      & $addIfMod $root
      foreach ($sub in @('mod', 'mods')) {
        $subPath = Join-Path $root $sub
        if (Test-Path -LiteralPath $subPath -PathType Container) {
          Get-ChildItem -LiteralPath $subPath -Directory | ForEach-Object { & $addIfMod $_.FullName }
        }
      }
      ConvertTo-Json -InputObject $found -Compress
    `;
    const r = await runPs(script);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to inspect repo").trim());
    const parsed = JSON.parse((r.stdout || "[]").trim() || "[]");
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.map((x) => ({ name: x.name, path: normPath(x.path) }));
  }

  const script = `
    root="$1"
    check() {
      d="$1"
      if [ -f "$d/mod.json" ] || [ -f "$d/main.js" ] || [ -f "$d/link.js" ]; then
        printf '%s\t%s\n' "$(basename "$d")" "$d"
      fi
    }
    check "$root"
    for sub in mod mods; do
      if [ -d "$root/$sub" ]; then
        for d in "$root/$sub"/*; do
          [ -d "$d" ] && check "$d"
        done
      fi
    done
  `;
  const r = await runSh(script, [dir]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to inspect repo").trim());
  return (r.stdout || "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, p] = line.split("\t");
      return { name, path: normPath(p) };
    });
}

export function deriveRepoFolderName(gitUrl) {
  const cleaned = String(gitUrl || "").trim().replace(/[\\/]+$/, "").replace(/\.git$/i, "");
  const m = cleaned.match(/([^/:\\]+)$/);
  return m ? m[1] : "";
}

export async function installFromGit(gitUrl, cloneBaseDir, customModName = "") {
  const url = String(gitUrl || "").trim();
  if (!url) throw new Error("Git URL is required.");
  const baseDir = expandHome(cloneBaseDir || "~/code/herdr-mods");
  const repoName = deriveRepoFolderName(url);
  if (!repoName) throw new Error("Cannot determine repository folder name from URL.");

  await ensureDir(baseDir);
  const cloneDir = joinPath(baseDir, repoName);
  if (await pathExists(cloneDir)) {
    throw new Error(`Target clone folder already exists: ${cloneDir}`);
  }

  const res = await exec("git", ["clone", url, toNativePath(cloneDir)], { timeout: 120000 });
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "git clone failed").trim());
  }

  const candidates = await discoverModsInFolder(cloneDir);
  if (candidates.length === 0) {
    throw new Error(`Cloned to ${cloneDir}, but no mod.json / main.js / link.js was found in root, mod/*, or mods/*.`);
  }

  const modsDir = joinPath(appHome(), "mods");
  await ensureDir(modsDir);

  const linked = [];
  const onlyOne = candidates.length === 1;
  for (const cand of candidates) {
    const modName = onlyOne && customModName.trim() ? customModName.trim() : cand.name;
    const err = validateModName(modName);
    if (err) throw new Error(`Invalid mod name '${modName}': ${err}`);
    const dest = joinPath(modsDir, modName);
    await createDirLink(cand.path, dest);
    linked.push({ name: modName, source: cand.path, dest });
  }
  return { cloneDir, linked };
}

export async function scaffoldNewMod(modName, baseDir, { link = true } = {}) {
  const nameErr = validateModName(modName);
  if (nameErr) throw new Error(nameErr);
  const name = modName.trim();
  const rootParent = expandHome(baseDir || "~/code/herdr-mods");
  const targetDir = joinPath(rootParent, name);
  if (await pathExists(targetDir)) {
    throw new Error(`Folder already exists: ${targetDir}`);
  }

  const modsDir = joinPath(appHome(), "mods");
  const linkDest = joinPath(modsDir, name);
  if (link && normPath(targetDir).toLowerCase() !== normPath(linkDest).toLowerCase()) {
    if (await pathExists(linkDest)) {
      throw new Error(`Mod already exists in mods/: ${linkDest}`);
    }
  }

  await ensureDir(targetDir);

  const modJson = JSON.stringify(
    {
      place: "none",
      title: name,
      overlay: { kind: "dialog", width: 520, height: 340 },
      palette: [
        {
          title: `Open ${name}`,
          command: "mod.open",
          args: { name },
          words: `${name} mod`,
        },
      ],
    },
    null,
    2,
  ) + "\n";

  const mainJs = `import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, closeOverlay, checking } from "herdr";

export default class ModView extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.handle.focus();
  }

  render() {
    const t = theme();
    const overlayId = props()?.overlay;
    return v_flex()
      .id("${name}-root")
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === "escape" && overlayId) closeOverlay(overlayId);
      })
      .size_full()
      .p(16)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().text_size(15).font_semibold().child("${name}"))
          .when(Boolean(overlayId), (el) =>
            el.child(
              div()
                .id("${name}-close")
                .px(8)
                .py(3)
                .rounded(5)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => closeOverlay(overlayId))
                .child("Esc"),
            ),
          ),
      )
      .child(
        div()
          .text_size(12)
          .text_color(t.muted)
          .child("Edit main.js and save to live-reload this mod."),
      );
  }
}
`;

  await writeTextFile(joinPath(targetDir, "mod.json"), modJson, null);
  await writeTextFile(joinPath(targetDir, "main.js"), mainJs, null);

  if (link && normPath(targetDir).toLowerCase() !== normPath(linkDest).toLowerCase()) {
    await ensureDir(modsDir);
    await createDirLink(targetDir, linkDest);
  }

  return { name, targetDir, linkDest };
}

export async function runHerdrCheck(modPath) {
  const res = await exec("herdr-app", ["check", toNativePath(modPath)], { timeout: 30000 });
  const out = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
  return {
    ok: res.code === 0,
    code: res.code,
    output: out || (res.code === 0 ? "Check passed with no errors." : `Exited with code ${res.code}`),
  };
}

export async function getHerdrStatus() {
  try {
    const res = await exec("herdr-app", ["status"], { timeout: 10000 });
    if (res.code !== 0) return { ok: false, errors: [], raw: (res.stderr || res.stdout || "").trim() };
    const data = JSON.parse(res.stdout || "{}");
    return {
      ok: true,
      layout: data.layout || null,
      errors: Array.isArray(data.errors) ? data.errors : [],
      raw: data,
    };
  } catch (e) {
    return { ok: false, errors: [], raw: String(e) };
  }
}

export async function openInFileManager(targetPath, { select = false } = {}) {
  const native = toNativePath(targetPath);
  if (isWindows()) {
    const args = select ? [`/select,${native}`] : [native];
    await exec("explorer.exe", args, { timeout: 10000 });
    return;
  }
  if (isMac()) {
    await exec("open", select ? ["-R", native] : [native], { timeout: 10000 });
    return;
  }
  const dir = select ? native.replace(/\/[^/]+$/, "") : native;
  await exec("xdg-open", [dir], { timeout: 10000 });
}

export async function openFileExternal(filePath) {
  const native = toNativePath(filePath);
  if (isWindows()) {
    await exec("cmd.exe", ["/c", "start", "", native], { timeout: 10000 });
    return;
  }
  if (isMac()) {
    await exec("open", [native], { timeout: 10000 });
    return;
  }
  await exec("xdg-open", [native], { timeout: 10000 });
}

export async function copyToClipboard(text) {
  if (isWindows()) {
    const r = await runPs(`Set-Clipboard -Value ${psQuote(text)}`);
    if (r.code !== 0) throw new Error((r.stderr || "Clipboard failed").trim());
    return;
  }
  if (isMac()) {
    const r = await runSh('printf %s "$1" | pbcopy', [text]);
    if (r.code !== 0) throw new Error((r.stderr || "pbcopy failed").trim());
    return;
  }
  const r = await runSh('if command -v wl-copy >/dev/null 2>&1; then printf %s "$1" | wl-copy; elif command -v xclip >/dev/null 2>&1; then printf %s "$1" | xclip -selection clipboard; else exit 1; fi', [text]);
  if (r.code !== 0) throw new Error("No clipboard tool found (wl-copy/xclip).");
}
