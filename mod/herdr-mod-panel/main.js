// Herdr Mod Panel: inspect, add, remove, update, locate mods and manage personal layout mod references.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  nextCommand,
  notify,
  pickFolder,
  props,
  run,
  setShared,
  theme,
} from "herdr";
import {
  SETTINGS_KEY,
  addLinkHandlerToLayout,
  addModBlockToLayout,
  loadModInventory,
  loadPanelSettings,
  removeLayoutModRef,
  replaceLayoutModRef,
} from "./model.js";
import {
  copyToClipboard,
  createDirLink,
  discoverModsInFolder,
  expandHome,
  gitFetchRepo,
  gitPullRepo,
  installFromGit,
  joinPath,
  openFileExternal,
  openInFileManager,
  removeModEntry,
  runHerdrCheck,
  scaffoldNewMod,
  tildePath,
  validateModName,
} from "./ops.js";

function truncate(str, max = 56) {
  const s = String(str ?? "");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function sourceLabel(kind) {
  if (kind === "linked") return "LINKED";
  if (kind === "local") return "LOCAL";
  return "SHIPPED";
}

function pill(text, bg, fg) {
  return div()
    .px(6)
    .py(2)
    .rounded(4)
    .bg(bg)
    .text_size(10.5)
    .font_medium()
    .text_color(fg)
    .flex_none()
    .child(text);
}

function btn(id, label, onClick, { t, primary = false, danger = false, disabled = false, compact = false } = {}) {
  const bg = primary ? t.solid : danger ? t.blocked : t.raised;
  const fg = primary ? t.solid_foreground : danger ? t.solid_foreground : t.foreground;
  const el = div()
    .id(id)
    .px(compact ? 8 : 10)
    .py(compact ? 4 : 6)
    .rounded(6)
    .border_1()
    .border_color(primary ? t.solid : danger ? t.blocked : t.border)
    .bg(bg)
    .text_size(compact ? 11 : 12)
    .font_medium()
    .text_color(fg)
    .flex_none()
    .child(label);
  if (disabled) {
    return el.opacity(0.45);
  }
  return el
    .cursor_pointer()
    .hover((s) => s.bg(primary ? t.accent : danger ? t.blocked : t.hover).border_color(primary ? t.accent : danger ? t.blocked : t.accent))
    .on_click(onClick);
}

function tabPill(id, label, active, onClick, t) {
  return div()
    .id(id)
    .px(10)
    .py(5)
    .rounded(6)
    .text_size(12)
    .font_medium()
    .cursor_pointer()
    .bg(active ? t.selected : t.chrome)
    .text_color(active ? t.foreground : t.muted)
    .border_1()
    .border_color(active ? t.accent : t.border)
    .hover((s) => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
    .on_click(onClick)
    .child(label);
}

function filterPill(id, label, active, onClick, t) {
  return div()
    .id(id)
    .px(8)
    .py(3)
    .rounded(5)
    .text_size(11)
    .font_medium()
    .cursor_pointer()
    .bg(active ? t.selected : t.background)
    .text_color(active ? t.foreground : t.muted)
    .border_1()
    .border_color(active ? t.accent : t.border)
    .hover((s) => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
    .on_click(onClick)
    .child(label);
}

function fieldInput(state, t, width) {
  let el = Input.new(state)
    .h(32)
    .px(9)
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .bg(t.background)
    .text_size(12)
    .text_color(t.foreground);
  if (width) el = el.w(width);
  else el = el.w_full();
  return el;
}

export default class HerdrModPanel extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.settings = loadPanelSettings();

    // Navigation & selection state
    this.view = "mods"; // "mods" | "layouts" | "add" | "settings"
    this.addTab = "git"; // "git" | "local" | "scaffold"
    this.filter = this.settings.filter || "personal"; // "personal" | "linked" | "local" | "shipped" | "all"
    this.search = "";
    this.selectedMod = null;
    this.selectedLayout = null;

    // Loaded inventory
    this.loading = false;
    this.busyText = "";
    this.banner = null; // { level: "info" | "success" | "error", text: string }
    this.inventory = {
      modsDir: joinPath(appHome(), "mods"),
      mods: [],
      layouts: [],
      status: { ok: true, layout: null, errors: [] },
      loadedAt: 0,
    };

    // Per-mod check results: Map<modName, { ok, output, at }>
    this.checkResults = new Map();

    // Inline workflow states
    this.removeState = null; // { name, deleteSource: boolean }
    this.cloneModState = null; // { sourceName }
    this.cloneLayoutState = null; // { sourceName }
    this.pickedLocalFolder = "";
    this.pickedLocalCandidates = [];
    this.scaffoldInBaseDir = true;

    // Layout reference editing states
    this.editingRefKey = null; // string key of ref being replaced
    this.confirmRemoveRefKey = null;
    this.addRefContainerId = ""; // container id or "__link_handlers__"
    this.addRefModName = "";

    // Inputs (fixed instances, released on close)
    this.searchInput = InputState.new({ placeholder: "Filter mods by name, path, branch…" });
    this.searchInput.on("change", (_e, cx) => {
      this.search = this.searchInput.value();
      cx.notify();
    });

    this.gitUrlInput = InputState.new({ placeholder: "https://github.com/user/repo.git or git@github.com:user/repo.git" });
    this.gitNameInput = InputState.new({ placeholder: "Optional mod name (auto-detected if blank)" });
    this.localNameInput = InputState.new({ placeholder: "Mod name in mods/ (defaults to folder name)" });
    this.scaffoldNameInput = InputState.new({ placeholder: "e.g. my-status-panel" });
    this.cloneAsInput = InputState.new({ placeholder: "New name (e.g. my-files)" });
    this.cloneLayoutAsInput = InputState.new({ placeholder: "New layout name (e.g. my-td)" });
    this.cloneDirInput = InputState.new({ value: this.settings.cloneBaseDir, placeholder: "~/code/herdr-mods" });
    this.replaceModInput = InputState.new({ placeholder: "New mod name" });
    this.addRefBlockIdInput = InputState.new({ placeholder: "Optional block id (defaults to mod name)" });

    this.inputs = [
      this.searchInput,
      this.gitUrlInput,
      this.gitNameInput,
      this.localNameInput,
      this.scaffoldNameInput,
      this.cloneAsInput,
      this.cloneLayoutAsInput,
      this.cloneDirInput,
      this.replaceModInput,
      this.addRefBlockIdInput,
    ];

    if (checking()) return;

    this.handle.focus();
    this.spawnRefresh(cx);

    cx.spawn(async (asyncCx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.handle.focus();
        } else if (cmd === "refresh") {
          await this.refreshAsync(asyncCx);
        }
        asyncCx.notify();
      }
    });
  }

  close() {
    for (const input of this.inputs || []) {
      try {
        input.release();
      } catch {}
    }
  }

  saveSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    setShared(SETTINGS_KEY, this.settings);
  }

  setBanner(level, text) {
    this.banner = text ? { level, text } : null;
  }

  spawnAction(cx, fn) {
    cx.spawn(async (asyncCx) => {
      try {
        await fn(asyncCx);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.setBanner("error", msg);
        asyncCx.notify();
      }
    });
  }

  spawnRefresh(cx, opts = {}) {
    cx.spawn(async (asyncCx) => {
      await this.refreshAsync(asyncCx, opts);
    });
  }

  runBusy(cx, label, fn) {
    if (this.busyText) return;
    cx.spawn(async (asyncCx) => {
      this.busyText = label;
      this.setBanner(null, "");
      asyncCx.notify();
      try {
        await fn(asyncCx);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.setBanner("error", msg);
        notify({ title: "Mod Panel", body: truncate(msg, 160), level: "error" });
      } finally {
        this.busyText = "";
        asyncCx.notify();
      }
    });
  }

  async refreshAsync(cx, { selectMod = null, selectLayout = null } = {}) {
    this.loading = true;
    cx.notify();
    try {
      const inv = await loadModInventory();
      this.inventory = inv;

      if (selectMod && inv.mods.some((m) => m.name === selectMod)) {
        this.selectedMod = selectMod;
      } else if (!this.selectedMod || !inv.mods.some((m) => m.name === this.selectedMod)) {
        const firstPersonal = inv.mods.find((m) => !m.isShipped);
        this.selectedMod = firstPersonal?.name ?? inv.mods[0]?.name ?? null;
      }

      if (selectLayout && inv.layouts.some((l) => l.name === selectLayout)) {
        this.selectedLayout = selectLayout;
      } else if (!this.selectedLayout || !inv.layouts.some((l) => l.name === this.selectedLayout)) {
        const activePersonal = inv.layouts.find((l) => l.active && !l.isShipped);
        const anyPersonal = inv.layouts.find((l) => !l.isShipped);
        const activeAny = inv.layouts.find((l) => l.active);
        this.selectedLayout = (activePersonal || anyPersonal || activeAny || inv.layouts[0])?.name ?? null;
      }

      this.syncLayoutAddDefaults();
    } catch (e) {
      this.setBanner("error", `Scan failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.loading = false;
      cx.notify();
    }
  }

  syncLayoutAddDefaults() {
    const lay = this.currentLayout();
    if (!lay) return;
    const validIds = new Set(lay.containers.map((c) => c.id));
    validIds.add("__link_handlers__");
    if (!this.addRefContainerId || !validIds.has(this.addRefContainerId)) {
      const stack = lay.containers.find((c) => c.type === "stack");
      this.addRefContainerId = stack?.id || lay.containers[0]?.id || "__link_handlers__";
    }
    if (!this.addRefModName || !this.inventory.mods.some((m) => m.name === this.addRefModName)) {
      const firstMod = this.inventory.mods.find((m) => !m.isShipped && !m.isSelf) || this.inventory.mods[0];
      this.addRefModName = firstMod?.name || "";
    }
  }

  filteredMods() {
    const q = this.search.trim().toLowerCase();
    return this.inventory.mods.filter((m) => {
      if (this.filter === "personal" && m.isShipped) return false;
      if (this.filter === "linked" && m.sourceKind !== "linked") return false;
      if (this.filter === "local" && m.sourceKind !== "local") return false;
      if (this.filter === "shipped" && !m.isShipped) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.title.toLowerCase().includes(q) ||
        m.resolved.toLowerCase().includes(q) ||
        (m.git?.branch || "").toLowerCase().includes(q)
      );
    });
  }

  currentMod() {
    return this.inventory.mods.find((m) => m.name === this.selectedMod) || null;
  }

  currentLayout() {
    return this.inventory.layouts.find((l) => l.name === this.selectedLayout) || null;
  }

  // --- Mod actions ---

  doCheckMod(mod, cx) {
    this.runBusy(cx, `Checking ${mod.name}…`, async () => {
      const res = await runHerdrCheck(mod.path);
      this.checkResults.set(mod.name, { ...res, at: Date.now() });
      this.setBanner(res.ok ? "success" : "error", res.ok ? `Check passed: ${mod.name}` : `Check failed: ${mod.name}`);
      notify({
        title: res.ok ? `Check passed: ${mod.name}` : `Check failed: ${mod.name}`,
        body: truncate(res.output, 140),
        level: res.ok ? "success" : "error",
      });
    });
  }

  doFetchMod(mod, cx) {
    if (!mod.git) return;
    this.runBusy(cx, `Fetching ${mod.name}…`, async (asyncCx) => {
      const info = await gitFetchRepo(mod.git.repoRoot);
      const behindText = info.behind > 0 ? `${info.behind} update(s) available` : "Up to date";
      this.setBanner("info", `${mod.name} (${info.branch}): ${behindText}`);
      await this.refreshAsync(asyncCx, { selectMod: mod.name });
    });
  }

  doPullMod(mod, cx) {
    if (!mod.git) return;
    this.runBusy(cx, `Pulling ${mod.name}…`, async (asyncCx) => {
      const { output } = await gitPullRepo(mod.git.repoRoot);
      this.setBanner("success", `Updated ${mod.name}: ${truncate(output.replace(/\s+/g, " "), 120)}`);
      notify({ title: `Updated ${mod.name}`, body: truncate(output, 140), level: "success" });
      await this.refreshAsync(asyncCx, { selectMod: mod.name });
    });
  }

  doFetchAll(cx) {
    const gitMods = this.inventory.mods.filter((m) => m.git && !m.isShipped);
    if (gitMods.length === 0) {
      this.setBanner("info", "No personal Git mods to fetch.");
      cx.notify();
      return;
    }
    const uniqueRoots = [...new Set(gitMods.map((m) => m.git.repoRoot))];
    this.runBusy(cx, `Fetching ${uniqueRoots.length} Git repo(s)…`, async (asyncCx) => {
      const failures = [];
      await Promise.all(
        uniqueRoots.map(async (root) => {
          try {
            await gitFetchRepo(root);
          } catch (e) {
            failures.push(`${tildePath(root)}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }),
      );
      await this.refreshAsync(asyncCx);
      if (failures.length > 0) {
        this.setBanner("error", `Fetched with ${failures.length} error(s): ${failures[0]}`);
      } else {
        const updatable = this.inventory.mods.filter((m) => (m.git?.behind || 0) > 0).length;
        this.setBanner(
          "success",
          updatable > 0
            ? `Fetched ${uniqueRoots.length} repo(s). ${updatable} mod(s) have updates ready.`
            : `Fetched ${uniqueRoots.length} repo(s). Everything is up to date.`,
        );
      }
    });
  }

  doRemoveMod(mod, deleteSource, cx) {
    this.runBusy(cx, `Removing ${mod.name}…`, async (asyncCx) => {
      await removeModEntry(mod, { deleteSource });
      this.removeState = null;
      this.checkResults.delete(mod.name);
      this.setBanner(
        "success",
        mod.isLink
          ? deleteSource
            ? `Unlinked ${mod.name} and deleted its source directory.`
            : `Unlinked ${mod.name} (source kept at ${tildePath(mod.resolved)}).`
          : `Deleted local mod ${mod.name}.`,
      );
      notify({ title: `Removed ${mod.name}`, level: "success" });
      await this.refreshAsync(asyncCx);
    });
  }

  doCloneShippedMod(sourceName, cx) {
    const asName = this.cloneAsInput.value().trim();
    if (asName) {
      const err = validateModName(asName);
      if (err) {
        this.setBanner("error", err);
        cx.notify();
        return;
      }
    }
    this.runBusy(cx, `Cloning ${sourceName}…`, async (asyncCx) => {
      run("mod.clone", asName ? { name: sourceName, as: asName } : { name: sourceName });
      this.cloneModState = null;
      this.cloneAsInput.set_value("");
      await asyncCx.sleep(300);
      await this.refreshAsync(asyncCx, { selectMod: asName || `${sourceName}-copy` });
      this.filter = "personal";
      this.saveSettings({ filter: "personal" });
      this.setBanner("success", `Cloned '${sourceName}' to '${asName || `${sourceName}-copy`}'.`);
    });
  }

  doInstallFromGit(cx) {
    const url = this.gitUrlInput.value().trim();
    const customName = this.gitNameInput.value().trim();
    this.runBusy(cx, "Cloning repository and linking mod…", async (asyncCx) => {
      const { linked } = await installFromGit(url, this.settings.cloneBaseDir, customName);
      this.gitUrlInput.set_value("");
      this.gitNameInput.set_value("");
      const first = linked[0]?.name || null;
      this.view = "mods";
      this.filter = "personal";
      this.saveSettings({ filter: "personal" });
      await this.refreshAsync(asyncCx, { selectMod: first });
      this.setBanner(
        "success",
        `Installed ${linked.map((x) => x.name).join(", ")} from Git.`,
      );
      notify({ title: "Mod installed", body: linked.map((x) => x.name).join(", "), level: "success" });
    });
  }

  doPickLocalFolder(cx) {
    this.spawnAction(cx, async (asyncCx) => {
      const folder = await pickFolder({ prompt: "Select Mod Folder" });
      if (!folder) return;
      this.pickedLocalFolder = folder;
      const found = await discoverModsInFolder(folder);
      this.pickedLocalCandidates = found;
      const defaultName = found[0]?.name || folder.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "";
      this.localNameInput.set_value(defaultName);
      this.setBanner(
        found.length > 0 ? "info" : "error",
        found.length > 0
          ? `Found ${found.length} mod folder(s) in selection.`
          : "Selected folder has no mod.json / main.js / link.js yet (you can still link it).",
      );
      asyncCx.notify();
    });
  }

  doLinkLocalFolder(cx) {
    if (!this.pickedLocalFolder) {
      this.setBanner("error", "Pick a local folder first.");
      cx.notify();
      return;
    }
    const targetSrc = this.pickedLocalCandidates.length === 1
      ? this.pickedLocalCandidates[0].path
      : this.pickedLocalFolder;
    const modName = this.localNameInput.value().trim();
    const err = validateModName(modName);
    if (err) {
      this.setBanner("error", err);
      cx.notify();
      return;
    }
    this.runBusy(cx, `Linking ${modName}…`, async (asyncCx) => {
      const dest = joinPath(this.inventory.modsDir, modName);
      const kind = await createDirLink(targetSrc, dest);
      this.pickedLocalFolder = "";
      this.pickedLocalCandidates = [];
      this.localNameInput.set_value("");
      this.view = "mods";
      this.filter = "personal";
      this.saveSettings({ filter: "personal" });
      await this.refreshAsync(asyncCx, { selectMod: modName });
      this.setBanner("success", `Linked ${modName} (${kind}).`);
      notify({ title: `Linked ${modName}`, body: tildePath(targetSrc), level: "success" });
    });
  }

  doScaffoldMod(cx) {
    const modName = this.scaffoldNameInput.value().trim();
    const err = validateModName(modName);
    if (err) {
      this.setBanner("error", err);
      cx.notify();
      return;
    }
    this.runBusy(cx, `Creating ${modName}…`, async (asyncCx) => {
      const base = this.scaffoldInBaseDir ? this.settings.cloneBaseDir : this.inventory.modsDir;
      const res = await scaffoldNewMod(modName, base, { link: this.scaffoldInBaseDir });
      this.scaffoldNameInput.set_value("");
      this.view = "mods";
      this.filter = "personal";
      this.saveSettings({ filter: "personal" });
      await this.refreshAsync(asyncCx, { selectMod: res.name });
      this.setBanner("success", `Created mod '${res.name}' at ${tildePath(res.targetDir)}.`);
      notify({ title: `Created ${res.name}`, body: tildePath(res.targetDir), level: "success" });
    });
  }

  // --- Layout actions ---

  doSwitchLayout(name, cx) {
    this.runBusy(cx, `Switching to layout ${name}…`, async (asyncCx) => {
      run("layout.switch", { name });
      await asyncCx.sleep(200);
      await this.refreshAsync(asyncCx, { selectLayout: name });
      this.setBanner("success", `Switched active layout to '${name}'.`);
    });
  }

  doCloneLayout(sourceName, cx) {
    const asName = this.cloneLayoutAsInput.value().trim();
    if (asName) {
      const err = validateModName(asName);
      if (err) {
        this.setBanner("error", err);
        cx.notify();
        return;
      }
    }
    this.runBusy(cx, `Cloning layout ${sourceName}…`, async (asyncCx) => {
      run("layout.clone", asName ? { name: sourceName, as: asName } : { name: sourceName });
      this.cloneLayoutState = null;
      this.cloneLayoutAsInput.set_value("");
      await asyncCx.sleep(300);
      await this.refreshAsync(asyncCx, { selectLayout: asName || `${sourceName}-copy` });
      this.setBanner("success", `Cloned layout '${sourceName}'.`);
    });
  }

  doReplaceRef(layoutName, ref, cx) {
    const nextMod = this.replaceModInput.value().trim();
    if (!nextMod) {
      this.setBanner("error", "Enter a replacement mod name.");
      cx.notify();
      return;
    }
    this.runBusy(cx, `Updating ${layoutName}.json…`, async (asyncCx) => {
      await replaceLayoutModRef(layoutName, ref, nextMod);
      this.editingRefKey = null;
      this.replaceModInput.set_value("");
      await this.refreshAsync(asyncCx, { selectLayout: layoutName });
      this.setBanner("success", `Updated ${ref.nodeId} in ${layoutName}.json → ${nextMod}`);
      notify({ title: `Updated ${layoutName}.json`, body: `${ref.nodeId} → ${nextMod}`, level: "success" });
    });
  }

  doRemoveRef(layoutName, ref, cx) {
    this.runBusy(cx, `Removing ${ref.nodeId} from ${layoutName}.json…`, async (asyncCx) => {
      await removeLayoutModRef(layoutName, ref);
      this.confirmRemoveRefKey = null;
      await this.refreshAsync(asyncCx, { selectLayout: layoutName });
      this.setBanner("success", `Removed ${ref.nodeId} (${ref.mod}) from ${layoutName}.json.`);
    });
  }

  doAddRefToLayout(layoutName, cx) {
    const modName = this.addRefModName.trim();
    if (!modName) {
      this.setBanner("error", "Select a mod to add.");
      cx.notify();
      return;
    }
    this.runBusy(cx, `Adding ${modName} to ${layoutName}.json…`, async (asyncCx) => {
      if (this.addRefContainerId === "__link_handlers__") {
        await addLinkHandlerToLayout(layoutName, modName);
      } else {
        const blockId = this.addRefBlockIdInput.value().trim();
        await addModBlockToLayout(layoutName, this.addRefContainerId, modName, blockId);
        this.addRefBlockIdInput.set_value("");
      }
      await this.refreshAsync(asyncCx, { selectLayout: layoutName });
      this.setBanner(
        "success",
        this.addRefContainerId === "__link_handlers__"
          ? `Added '${modName}' to link_handlers in ${layoutName}.json.`
          : `Added '${modName}' block into '${this.addRefContainerId}' in ${layoutName}.json.`,
      );
      notify({ title: `Updated ${layoutName}.json`, body: `Added ${modName}`, level: "success" });
    });
  }

  // --- Rendering ---

  renderHeader(t) {
    const overlayId = props()?.overlay;
    const personalCount = this.inventory.mods.filter((m) => !m.isShipped).length;
    const shippedCount = this.inventory.mods.filter((m) => m.isShipped).length;
    const errCount = this.inventory.status.errors.length;
    const busy = Boolean(this.busyText);

    return h_flex()
      .h(48)
      .flex_none()
      .px(16)
      .gap(10)
      .items_center()
      .justify_between()
      .bg(t.chrome)
      .border_b_1()
      .border_color(t.border)
      .child(
        h_flex()
          .items_center()
          .gap(10)
          .child(div().text_size(14.5).font_semibold().text_color(t.foreground).child("Herdr Mod Panel"))
          .child(pill(`${personalCount} personal · ${shippedCount} shipped`, t.raised, t.muted))
          .when(errCount > 0, (el) => el.child(pill(`${errCount} status err`, t.blocked, t.solid_foreground))),
      )
      .child(
        h_flex()
          .items_center()
          .gap(6)
          .child(tabPill("nav-mods", "Mods", this.view === "mods", (_e, cx) => { this.view = "mods"; cx.notify(); }, t))
          .child(tabPill("nav-layouts", "Layouts", this.view === "layouts", (_e, cx) => { this.view = "layouts"; this.syncLayoutAddDefaults(); cx.notify(); }, t))
          .child(tabPill("nav-add", "+ Add Mod", this.view === "add", (_e, cx) => { this.view = "add"; cx.notify(); }, t))
          .child(tabPill("nav-settings", "Settings", this.view === "settings", (_e, cx) => { this.view = "settings"; this.cloneDirInput.set_value(this.settings.cloneBaseDir); cx.notify(); }, t)),
      )
      .child(
        h_flex()
          .items_center()
          .gap(6)
          .child(btn("hdr-fetch-all", "Fetch All", (_e, cx) => this.doFetchAll(cx), { t, compact: true, disabled: busy }))
          .child(btn("hdr-refresh", this.loading ? "Scanning…" : "Refresh", (_e, cx) => this.spawnRefresh(cx), { t, compact: true, disabled: busy || this.loading }))
          .when(Boolean(overlayId), (el) =>
            el.child(
              div()
                .id("hdr-close")
                .px(8)
                .py(4)
                .rounded(5)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => closeOverlay(overlayId))
                .child("Esc"),
            ),
          ),
      );
  }

  renderBanner(t) {
    if (!this.busyText && !this.banner) return null;
    const isBusy = Boolean(this.busyText);
    const level = isBusy ? "info" : this.banner.level;
    const text = isBusy ? this.busyText : this.banner.text;
    const borderCol = level === "error" ? t.blocked : level === "success" ? t.done : t.accent;
    return h_flex()
      .flex_none()
      .px(16)
      .py(7)
      .gap(10)
      .items_center()
      .justify_between()
      .bg(t.surface)
      .border_b_1()
      .border_color(borderCol)
      .child(div().text_size(12).text_color(level === "error" ? t.blocked : t.foreground).child(text))
      .when(!isBusy, (el) =>
        el.child(
          div()
            .id("banner-dismiss")
            .px(6)
            .py(2)
            .rounded(4)
            .text_size(11)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.banner = null; cx.notify(); })
            .child("×"),
        ),
      );
  }

  renderModRow(mod, selected, t) {
    const check = this.checkResults.get(mod.name);
    const hasErr = mod.errors.length > 0 || (check && !check.ok);
    const behind = mod.git?.behind || 0;
    const ahead = mod.git?.ahead || 0;
    const dirty = mod.git?.dirtyCount || 0;

    return v_flex()
      .id(`mod-row-${mod.name}`)
      .px(10)
      .py(8)
      .gap(4)
      .rounded(7)
      .cursor_pointer()
      .bg(selected ? t.selected : t.surface)
      .border_1()
      .border_color(selected ? t.accent : hasErr ? t.blocked : t.border)
      .hover((s) => s.bg(selected ? t.selected : t.hover))
      .on_click((_e, cx) => {
        this.selectedMod = mod.name;
        this.removeState = null;
        this.cloneModState = null;
        cx.notify();
      })
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(6)
          .child(
            h_flex()
              .items_center()
              .gap(6)
              .min_w(0)
              .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(mod.name))
              .when(mod.isSelf, (el) => el.child(pill("SELF", t.raised, t.accent))),
          )
          .child(
            h_flex()
              .items_center()
              .gap(4)
              .when(hasErr, (el) => el.child(pill("ERR", t.blocked, t.solid_foreground)))
              .when(behind > 0, (el) => el.child(pill(`↓${behind}`, t.working, t.solid_foreground)))
              .when(ahead > 0, (el) => el.child(pill(`↑${ahead}`, t.raised, t.accent)))
              .when(dirty > 0, (el) => el.child(pill(`*${dirty}`, t.raised, t.working)))
              .child(
                pill(
                  mod.git ? "GIT" : sourceLabel(mod.sourceKind),
                  mod.sourceKind === "linked" ? t.raised : mod.sourceKind === "local" ? t.chrome : t.background,
                  mod.sourceKind === "shipped" ? t.dim : t.muted,
                ),
              ),
          ),
      )
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(6)
          .child(
            div()
              .text_size(11)
              .text_color(t.muted)
              .child(
                mod.broken
                  ? "Broken link!"
                  : mod.git
                    ? `${mod.git.branch} · ${truncate(tildePath(mod.resolved), 30)}`
                    : mod.isShipped
                      ? mod.title !== mod.name ? mod.title : "Shipped by Herdr"
                      : truncate(tildePath(mod.resolved), 36),
              ),
          )
          .when(mod.layoutRefs.length > 0, (el) =>
            el.child(
              div()
                .text_size(10.5)
                .text_color(t.dim)
                .child(`${mod.layoutRefs.length} ref`),
            ),
          ),
      );
  }

  renderModsView(t) {
    const mods = this.filteredMods();
    const sel = this.currentMod();
    const busy = Boolean(this.busyText);

    const personalCnt = this.inventory.mods.filter((m) => !m.isShipped).length;
    const linkedCnt = this.inventory.mods.filter((m) => m.sourceKind === "linked").length;
    const localCnt = this.inventory.mods.filter((m) => m.sourceKind === "local").length;
    const shippedCnt = this.inventory.mods.filter((m) => m.isShipped).length;

    const setFilter = (f) => (_e, cx) => {
      this.filter = f;
      this.saveSettings({ filter: f });
      cx.notify();
    };

    const leftPane = v_flex()
      .w(330)
      .flex_none()
      .h_full()
      .min_h(0)
      .p(12)
      .gap(10)
      .bg(t.chrome)
      .border_r_1()
      .border_color(t.border)
      .child(fieldInput(this.searchInput, t))
      .child(
        h_flex()
          .flex_wrap()
          .gap(5)
          .child(filterPill("flt-personal", `Personal (${personalCnt})`, this.filter === "personal", setFilter("personal"), t))
          .child(filterPill("flt-linked", `Linked (${linkedCnt})`, this.filter === "linked", setFilter("linked"), t))
          .child(filterPill("flt-local", `Local (${localCnt})`, this.filter === "local", setFilter("local"), t))
          .child(filterPill("flt-shipped", `Shipped (${shippedCnt})`, this.filter === "shipped", setFilter("shipped"), t))
          .child(filterPill("flt-all", `All (${this.inventory.mods.length})`, this.filter === "all", setFilter("all"), t)),
      )
      .child(
        v_flex()
          .id("mods-list-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(6)
          .children(
            mods.length > 0
              ? mods.map((m) => this.renderModRow(m, m.name === this.selectedMod, t))
              : [
                  div()
                    .p(16)
                    .text_size(12)
                    .text_color(t.muted)
                    .child("No mods match this filter."),
                ],
          ),
      );

    const rightPane = v_flex()
      .id("mod-detail-scroll")
      .flex_1()
      .min_w(0)
      .h_full()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(16)
      .gap(14)
      .bg(t.background)
      .child(sel ? this.renderModDetail(sel, t, busy) : div().text_size(13).text_color(t.muted).child("Select a mod to inspect."));

    return h_flex().flex_1().min_h(0).size_full().child(leftPane).child(rightPane);
  }

  renderModDetail(mod, t, busy) {
    const check = this.checkResults.get(mod.name);
    const removing = this.removeState?.name === mod.name;
    const cloning = this.cloneModState?.sourceName === mod.name;

    const personalRefs = mod.layoutRefs.filter((r) => !r.isShipped);

    return v_flex()
      .gap(14)
      // Title & badges
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(10)
          .child(
            v_flex()
              .gap(3)
              .child(
                h_flex()
                  .items_center()
                  .gap(8)
                  .child(div().text_size(17).font_semibold().text_color(t.foreground).child(mod.name))
                  .child(pill(sourceLabel(mod.sourceKind), t.raised, t.foreground))
                  .when(Boolean(mod.linkType), (el) => el.child(pill(mod.linkType, t.chrome, t.muted)))
                  .when(Boolean(check), (el) =>
                    el.child(pill(check.ok ? "CHECK OK" : "CHECK FAIL", check.ok ? t.done : t.blocked, t.solid_foreground)),
                  ),
              )
              .when(mod.title !== mod.name, (el) =>
                el.child(div().text_size(12).text_color(t.muted).child(mod.title)),
              ),
          ),
      )
      // Actions bar
      .child(
        h_flex()
          .flex_wrap()
          .gap(6)
          .child(
            btn("act-check", "Check Mod", (_e, cx) => this.doCheckMod(mod, cx), { t, primary: true, disabled: busy || mod.broken }),
          )
          .when(Boolean(mod.git), (el) =>
            el
              .child(btn("act-fetch", "Git Fetch", (_e, cx) => this.doFetchMod(mod, cx), { t, disabled: busy }))
              .child(
                btn(
                  "act-pull",
                  mod.git.behind > 0 ? `Git Pull (↓${mod.git.behind})` : "Git Pull",
                  (_e, cx) => this.doPullMod(mod, cx),
                  { t, primary: mod.git.behind > 0, disabled: busy || mod.git.dirty },
                ),
              ),
          )
          .child(
            btn(
              "act-open-folder",
              mod.isLink ? "Open Source Folder" : "Open Folder",
              (_e, cx) => this.spawnAction(cx, () => openInFileManager(mod.resolved)),
              { t, disabled: mod.broken },
            ),
          )
          .when(mod.isLink, (el) =>
            el.child(
              btn(
                "act-reveal-link",
                "Reveal Link in mods/",
                (_e, cx) => this.spawnAction(cx, () => openInFileManager(mod.path, { select: true })),
                { t },
              ),
            ),
          )
          .child(
            btn(
              "act-term",
              "Terminal Here",
              () => {
                run("tab.new", { name: mod.name, folder: mod.resolved });
                if (props()?.overlay) closeOverlay(props().overlay);
              },
              { t, disabled: mod.broken },
            ),
          )
          .child(
            btn(
              "act-copy-path",
              "Copy Path",
              (_e, cx) => this.spawnAction(cx, async (asyncCx) => {
                await copyToClipboard(mod.resolved);
                this.setBanner("info", `Copied: ${mod.resolved}`);
                asyncCx.notify();
              }),
              { t },
            ),
          )
          .when(mod.hasMain && !mod.broken, (el) =>
            el.child(
              btn(
                "act-open-main",
                "Open main.js",
                (_e, cx) => this.spawnAction(cx, () => openFileExternal(joinPath(mod.resolved, "main.js"))),
                { t },
              ),
            ),
          )
          .when(mod.hasModJson && !mod.broken, (el) =>
            el.child(
              btn(
                "act-open-modjson",
                "Open mod.json",
                (_e, cx) => this.spawnAction(cx, () => openFileExternal(joinPath(mod.resolved, "mod.json"))),
                { t },
              ),
            ),
          )
          .when(mod.hasMain && !mod.isSelf && !mod.broken, (el) =>
            el
              .child(
                btn(
                  "act-open-overlay",
                  "Open Overlay",
                  () => {
                    if (props()?.overlay) closeOverlay(props().overlay);
                    run("mod.open", { name: mod.name });
                  },
                  { t },
                ),
              )
              .child(
                btn(
                  "act-open-tab",
                  "Open in Tab",
                  () => {
                    run("tab.new", { name: mod.title || mod.name, mod: mod.name });
                    if (props()?.overlay) closeOverlay(props().overlay);
                  },
                  { t },
                ),
              ),
          )
          .when(mod.isShipped, (el) =>
            el.child(
              btn(
                "act-clone-shipped",
                "Clone to Personal Copy",
                (_e, cx) => {
                  this.cloneModState = { sourceName: mod.name };
                  this.cloneAsInput.set_value(`${mod.name}-copy`);
                  cx.notify();
                },
                { t, disabled: busy },
              ),
            ),
          )
          .when(!mod.isShipped && !mod.isSelf, (el) =>
            el.child(
              btn(
                "act-remove",
                mod.isLink ? "Unlink / Remove" : "Delete Mod",
                (_e, cx) => {
                  this.removeState = { name: mod.name, deleteSource: false };
                  cx.notify();
                },
                { t, danger: true, disabled: busy },
              ),
            ),
          ),
      )
      // Inline clone shipped mod card
      .when(cloning, (el) =>
        el.child(
          v_flex()
            .p(12)
            .gap(8)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.accent)
            .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`Clone shipped mod '${mod.name}'`))
            .child(
              div()
                .text_size(11.5)
                .text_color(t.muted)
                .child("Shipped mods are overwritten on Herdr updates. Clone it to customize safely, then point your personal layout to the clone."),
            )
            .child(
              h_flex()
                .gap(8)
                .items_center()
                .child(div().flex_1().child(fieldInput(this.cloneAsInput, t)))
                .child(btn("clone-mod-confirm", "Clone", (_e, cx) => this.doCloneShippedMod(mod.name, cx), { t, primary: true, disabled: busy }))
                .child(btn("clone-mod-cancel", "Cancel", (_e, cx) => { this.cloneModState = null; cx.notify(); }, { t })),
            ),
        ),
      )
      // Inline remove confirmation card
      .when(removing, (el) =>
        el.child(
          v_flex()
            .p(12)
            .gap(8)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.blocked)
            .child(
              div()
                .text_size(12.5)
                .font_semibold()
                .text_color(t.blocked)
                .child(mod.isLink ? `Unlink '${mod.name}' from mods/?` : `Permanently delete local mod '${mod.name}'?`),
            )
            .when(personalRefs.length > 0, (box) =>
              box.child(
                div()
                  .p(8)
                  .rounded(6)
                  .bg(t.background)
                  .border_1()
                  .border_color(t.working)
                  .text_size(11.5)
                  .text_color(t.working)
                  .child(
                    `Warning: Still referenced by personal layout(s): ${[...new Set(personalRefs.map((r) => `${r.layout}.json (${r.ref.nodeId})`))].join(", ")}. Consider removing or replacing references in the Layouts tab first.`,
                  ),
              ),
            )
            .when(mod.isLink && !mod.broken, (box) =>
              box.child(
                h_flex()
                  .id("toggle-del-source")
                  .items_center()
                  .gap(8)
                  .cursor_pointer()
                  .on_click((_e, cx) => {
                    this.removeState = { ...this.removeState, deleteSource: !this.removeState.deleteSource };
                    cx.notify();
                  })
                  .child(
                    div()
                      .w(14)
                      .h(14)
                      .rounded(3)
                      .border_1()
                      .border_color(this.removeState.deleteSource ? t.blocked : t.border)
                      .bg(this.removeState.deleteSource ? t.blocked : t.background),
                  )
                  .child(
                    div()
                      .text_size(11.5)
                      .text_color(this.removeState.deleteSource ? t.blocked : t.muted)
                      .child(`Also permanently delete source folder: ${tildePath(mod.resolved)}`),
                  ),
              ),
            )
            .child(
              h_flex()
                .gap(8)
                .child(
                  btn(
                    "confirm-remove-go",
                    mod.isLink
                      ? this.removeState.deleteSource
                        ? "Unlink & Delete Source"
                        : "Unlink Only (Keep Source)"
                      : "Delete Folder",
                    (_e, cx) => this.doRemoveMod(mod, Boolean(this.removeState?.deleteSource), cx),
                    { t, danger: true, disabled: busy },
                  ),
                )
                .child(btn("confirm-remove-cancel", "Cancel", (_e, cx) => { this.removeState = null; cx.notify(); }, { t })),
            ),
        ),
      )
      // Paths & Metadata Card
      .child(
        v_flex()
          .p(12)
          .gap(7)
          .rounded(8)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Location & Manifest"))
          .child(this.renderKv("Mount path", tildePath(mod.path), t))
          .when(mod.isLink, (el) => el.child(this.renderKv("Source target", tildePath(mod.resolved), t)))
          .child(
            this.renderKv(
              "Files",
              [mod.hasModJson && "mod.json", mod.hasMain && "main.js", mod.hasLinkJs && "link.js"]
                .filter(Boolean)
                .join(", ") || "None detected",
              t,
            ),
          )
          .child(
            this.renderKv(
              "Manifest",
              `place=${mod.place} · palette=${mod.paletteCount} · link_handlers=${mod.linkRuleCount}`,
              t,
            ),
          ),
      )
      // Git Card
      .when(Boolean(mod.git), (el) =>
        el.child(
          v_flex()
            .p(12)
            .gap(7)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(mod.git.behind > 0 ? t.working : t.border)
            .child(
              h_flex()
                .items_center()
                .justify_between()
                .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Git Repository"))
                .child(
                  h_flex()
                    .gap(5)
                    .child(pill(mod.git.branch, t.raised, t.accent))
                    .when(mod.git.dirty, (b) => b.child(pill(`${mod.git.dirtyCount} uncommitted`, t.working, t.solid_foreground)))
                    .when(mod.git.behind > 0, (b) => b.child(pill(`${mod.git.behind} behind`, t.working, t.solid_foreground)))
                    .when(mod.git.ahead > 0, (b) => b.child(pill(`${mod.git.ahead} ahead`, t.raised, t.foreground))),
                ),
            )
            .child(this.renderKv("Repo root", tildePath(mod.git.repoRoot), t))
            .when(Boolean(mod.git.remote), (b) => b.child(this.renderKv("Remote", mod.git.remote, t)))
            .when(Boolean(mod.git.commitHash), (b) =>
              b.child(
                this.renderKv(
                  "HEAD",
                  `${mod.git.commitHash} (${mod.git.commitAgo}) — ${truncate(mod.git.commitSubject, 64)}`,
                  t,
                ),
              ),
            )
            .when(mod.git.dirty, (b) =>
              b.child(
                div()
                  .text_size(11)
                  .text_color(t.working)
                  .child("Git Pull is disabled while working tree has uncommitted changes."),
              ),
            ),
        ),
      )
      // Layout References Card
      .child(
        v_flex()
          .p(12)
          .gap(7)
          .rounded(8)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(div().text_size(12).font_semibold().text_color(t.foreground).child(`Layout References (${mod.layoutRefs.length})`))
              .child(
                btn(
                  "jump-to-layouts",
                  "Edit in Layouts →",
                  (_e, cx) => {
                    const preferred = personalRefs[0]?.layout || mod.layoutRefs[0]?.layout || this.selectedLayout;
                    if (preferred) this.selectedLayout = preferred;
                    this.view = "layouts";
                    this.syncLayoutAddDefaults();
                    cx.notify();
                  },
                  { t, compact: true },
                ),
              ),
          )
          .children(
            mod.layoutRefs.length > 0
              ? mod.layoutRefs.map((r, idx) =>
                  h_flex()
                    .id(`mod-ref-${idx}`)
                    .px(8)
                    .py(5)
                    .rounded(5)
                    .bg(t.background)
                    .items_center()
                    .justify_between()
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => {
                      this.selectedLayout = r.layout;
                      this.view = "layouts";
                      this.syncLayoutAddDefaults();
                      cx.notify();
                    })
                    .child(
                      h_flex()
                        .items_center()
                        .gap(6)
                        .child(div().text_size(12).font_medium().text_color(t.foreground).child(`${r.layout}.json`))
                        .child(div().text_size(11.5).text_color(t.accent).child(`#${r.ref.nodeId}`))
                        .child(div().text_size(11).text_color(t.muted).child(`(${r.ref.kind})`)),
                    )
                    .child(
                      h_flex()
                        .gap(4)
                        .when(r.active, (b) => b.child(pill("ACTIVE", t.done, t.solid_foreground)))
                        .child(pill(r.isShipped ? "SHIPPED" : "PERSONAL", t.raised, t.muted)),
                    ),
                )
              : [
                  div()
                    .text_size(11.5)
                    .text_color(t.muted)
                    .child("Not directly referenced in any layout (opened on demand via command palette, mod.open, or tab.new)."),
                ],
          ),
      )
      // Errors / Check Output Card
      .when(mod.errors.length > 0 || Boolean(check), (el) =>
        el.child(
          v_flex()
            .p(12)
            .gap(8)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(mod.errors.length > 0 || (check && !check.ok) ? t.blocked : t.done)
            .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Diagnostics & Check Output"))
            .children(
              mod.errors.map((err) =>
                div()
                  .p(8)
                  .rounded(5)
                  .bg(t.background)
                  .text_size(11.5)
                  .text_color(t.blocked)
                  .child(typeof err === "string" ? err : JSON.stringify(err)),
              ),
            )
            .when(Boolean(check), (b) =>
              b.child(
                div()
                  .p(8)
                  .rounded(5)
                  .bg(t.background)
                  .text_size(11.5)
                  .text_color(check.ok ? t.done : t.blocked)
                  .child(check.output),
              ),
            ),
        ),
      );
  }

  renderKv(label, value, t) {
    return h_flex()
      .gap(10)
      .items_start()
      .child(div().w(105).flex_none().text_size(11.5).text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.foreground).child(String(value ?? "")));
  }

  // --- Layouts View ---

  renderLayoutsView(t) {
    const busy = Boolean(this.busyText);
    const ordered = [...this.inventory.layouts].sort((a, b) => {
      if (a.isShipped !== b.isShipped) return a.isShipped ? 1 : -1;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    const lay = this.currentLayout();

    const leftPane = v_flex()
      .w(290)
      .flex_none()
      .h_full()
      .min_h(0)
      .p(12)
      .gap(8)
      .bg(t.chrome)
      .border_r_1()
      .border_color(t.border)
      .child(div().text_size(12).font_semibold().text_color(t.muted).child("Layouts (click Use to switch)"))
      .child(
        v_flex()
          .id("layouts-list-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(6)
          .children(
            ordered.map((l) => {
              const selected = l.name === this.selectedLayout;
              return h_flex()
                .id(`lay-row-${l.name}`)
                .px(10)
                .py(8)
                .gap(8)
                .rounded(7)
                .items_center()
                .justify_between()
                .cursor_pointer()
                .bg(selected ? t.selected : t.surface)
                .border_1()
                .border_color(selected ? t.accent : t.border)
                .hover((s) => s.bg(selected ? t.selected : t.hover))
                .on_click((_e, cx) => {
                  this.selectedLayout = l.name;
                  this.editingRefKey = null;
                  this.confirmRemoveRefKey = null;
                  this.cloneLayoutState = null;
                  this.syncLayoutAddDefaults();
                  cx.notify();
                })
                .child(
                  v_flex()
                    .gap(3)
                    .min_w(0)
                    .child(
                      h_flex()
                        .items_center()
                        .gap(5)
                        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`${l.name}.json`))
                        .when(l.active, (b) => b.child(pill("ACTIVE", t.done, t.solid_foreground))),
                    )
                    .child(
                      div()
                        .text_size(11)
                        .text_color(t.muted)
                        .child(`${l.isShipped ? "Shipped" : "Personal"} · ${l.refs.length} mod ref(s)`),
                    ),
                )
                .child(
                  l.active
                    ? pill("Shown", t.raised, t.muted)
                    : btn(
                        `lay-use-${l.name}`,
                        "Use",
                        (_e, cx) => {
                          cx.stop_propagation();
                          this.doSwitchLayout(l.name, cx);
                        },
                        { t, compact: true, primary: true, disabled: busy },
                      ),
                );
            }),
          ),
      );

    const rightPane = v_flex()
      .id("layout-detail-scroll")
      .flex_1()
      .min_w(0)
      .h_full()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(16)
      .gap(14)
      .bg(t.background)
      .child(lay ? this.renderLayoutDetail(lay, t, busy) : div().text_size(13).text_color(t.muted).child("Select a layout."));

    return h_flex().flex_1().min_h(0).size_full().child(leftPane).child(rightPane);
  }

  renderLayoutDetail(lay, t, busy) {
    const cloning = this.cloneLayoutState?.sourceName === lay.name;
    const modNames = this.inventory.mods.map((m) => m.name);
    const modSet = new Set(modNames);
    const containerChoices = [
      ...lay.containers
        .filter((c) => c.type === "stack")
        .map((c) => ({ id: c.id, label: `${c.id} (stack · ${c.childCount})` })),
      ...lay.containers
        .filter((c) => c.type !== "stack")
        .map((c) => ({ id: c.id, label: `${c.id} (${c.type})` })),
      { id: "__link_handlers__", label: "root.link_handlers[]" },
    ];

    return v_flex()
      .gap(14)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(10)
          .child(
            v_flex()
              .gap(3)
              .child(
                h_flex()
                  .items_center()
                  .gap(8)
                  .child(div().text_size(17).font_semibold().text_color(t.foreground).child(`${lay.name}.json`))
                  .when(lay.active, (b) => b.child(pill("ACTIVE", t.done, t.solid_foreground)))
                  .child(pill(lay.isShipped ? "SHIPPED (READ-ONLY)" : "PERSONAL", t.raised, lay.isShipped ? t.muted : t.accent)),
              )
              .child(div().text_size(11.5).text_color(t.muted).child(tildePath(lay.filePath))),
          )
          .child(
            h_flex()
              .gap(6)
              .when(!lay.active, (b) =>
                b.child(btn("lay-switch-btn", "Switch to Layout", (_e, cx) => this.doSwitchLayout(lay.name, cx), { t, primary: true, disabled: busy })),
              )
              .child(
                btn(
                  "lay-clone-btn",
                  "Clone Layout",
                  (_e, cx) => {
                    this.cloneLayoutState = { sourceName: lay.name };
                    this.cloneLayoutAsInput.set_value(`${lay.name}-copy`);
                    cx.notify();
                  },
                  { t, disabled: busy },
                ),
              )
              .child(
                btn(
                  "lay-open-json",
                  "Open JSON",
                  (_e, cx) => this.spawnAction(cx, () => openFileExternal(lay.filePath)),
                  { t },
                ),
              )
              .child(
                btn(
                  "lay-reveal",
                  "Reveal File",
                  (_e, cx) => this.spawnAction(cx, () => openInFileManager(lay.filePath, { select: true })),
                  { t },
                ),
              ),
          ),
      )
      // Clone layout prompt
      .when(cloning, (el) =>
        el.child(
          v_flex()
            .p(12)
            .gap(8)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.accent)
            .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`Clone '${lay.name}.json' as a personal layout`))
            .child(
              h_flex()
                .gap(8)
                .items_center()
                .child(div().flex_1().child(fieldInput(this.cloneLayoutAsInput, t)))
                .child(btn("lay-clone-go", "Clone & Switch", (_e, cx) => this.doCloneLayout(lay.name, cx), { t, primary: true, disabled: busy }))
                .child(btn("lay-clone-cancel", "Cancel", (_e, cx) => { this.cloneLayoutState = null; cx.notify(); }, { t })),
            ),
        ),
      )
      // Read-only notice for shipped layout
      .when(lay.isShipped, (el) =>
        el.child(
          div()
            .p(10)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .text_size(12)
            .text_color(t.muted)
            .child("Shipped layouts are managed by Herdr and reset on updates. Click 'Clone Layout' to create an editable personal copy."),
        ),
      )
      // Add Mod Reference card (personal layouts only)
      .when(!lay.isShipped && !lay.parseError, (el) =>
        el.child(
          v_flex()
            .p(12)
            .gap(10)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`Add Mod Reference to ${lay.name}.json`))
            .child(
              v_flex()
                .gap(5)
                .child(div().text_size(11).text_color(t.muted).child("1. Target container / hook"))
                .child(
                  h_flex()
                    .flex_wrap()
                    .gap(5)
                    .children(
                      containerChoices.slice(0, 12).map((c) =>
                        filterPill(
                          `addref-c-${c.id}`,
                          c.label,
                          this.addRefContainerId === c.id,
                          (_e, cx) => { this.addRefContainerId = c.id; cx.notify(); },
                          t,
                        ),
                      ),
                    ),
                ),
            )
            .child(
              v_flex()
                .gap(5)
                .child(div().text_size(11).text_color(t.muted).child("2. Mod to add"))
                .child(
                  h_flex()
                    .flex_wrap()
                    .gap(5)
                    .children(
                      this.inventory.mods
                        .filter((m) => !m.isShipped || ["files", "changes", "agents", "spaces", "tabs"].includes(m.name))
                        .map((m) =>
                          filterPill(
                            `addref-m-${m.name}`,
                            m.name,
                            this.addRefModName === m.name,
                            (_e, cx) => { this.addRefModName = m.name; cx.notify(); },
                            t,
                          ),
                        ),
                    ),
                ),
            )
            .child(
              h_flex()
                .gap(8)
                .items_center()
                .when(this.addRefContainerId !== "__link_handlers__", (b) =>
                  b.child(div().flex_1().child(fieldInput(this.addRefBlockIdInput, t))),
                )
                .child(
                  btn(
                    "addref-submit",
                    `+ Add '${this.addRefModName || "mod"}'`,
                    (_e, cx) => this.doAddRefToLayout(lay.name, cx),
                    { t, primary: true, disabled: busy || !this.addRefModName },
                  ),
                ),
            ),
        ),
      )
      // Current Mod References list
      .child(
        v_flex()
          .p(12)
          .gap(8)
          .rounded(8)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`Mod References (${lay.refs.length})`))
          .children(
            lay.refs.length > 0
              ? lay.refs.map((ref, idx) => {
                  const refKey = `${lay.name}:${idx}:${ref.nodeId}`;
                  const editing = this.editingRefKey === refKey;
                  const confirmingDel = this.confirmRemoveRefKey === refKey;
                  const missing = !modSet.has(ref.mod);
                  const propsSummary = ref.props ? truncate(JSON.stringify(ref.props), 42) : "";

                  return v_flex()
                    .p(9)
                    .gap(7)
                    .rounded(6)
                    .bg(t.background)
                    .border_1()
                    .border_color(missing ? t.blocked : editing ? t.accent : t.border)
                    .child(
                      h_flex()
                        .items_center()
                        .justify_between()
                        .gap(8)
                        .child(
                          h_flex()
                            .items_center()
                            .gap(7)
                            .flex_wrap()
                            .child(div().text_size(12).font_semibold().text_color(t.foreground).child(`#${ref.nodeId}`))
                            .child(div().text_size(11.5).text_color(t.dim).child("→"))
                            .child(
                              div()
                                .id(`ref-jump-${idx}`)
                                .px(6)
                                .py(2)
                                .rounded(4)
                                .bg(missing ? t.blocked : t.raised)
                                .text_size(11.5)
                                .font_medium()
                                .text_color(missing ? t.solid_foreground : t.accent)
                                .cursor_pointer()
                                .hover((s) => s.bg(t.hover))
                                .on_click((_e, cx) => {
                                  if (modSet.has(ref.mod)) {
                                    this.selectedMod = ref.mod;
                                    this.filter = "all";
                                    this.view = "mods";
                                    cx.notify();
                                  }
                                })
                                .child(missing ? `${ref.mod} (missing!)` : ref.mod),
                            )
                            .child(pill(ref.kind, t.chrome, t.muted))
                            .when(Boolean(ref.parentId), (b) =>
                              b.child(div().text_size(10.5).text_color(t.dim).child(`in ${ref.parentId}`)),
                            )
                            .when(Boolean(propsSummary), (b) =>
                              b.child(div().text_size(10.5).text_color(t.dim).child(propsSummary)),
                            ),
                        )
                        .when(!lay.isShipped, (b) =>
                          b.child(
                            h_flex()
                              .gap(5)
                              .when(ref.replaceable, (x) =>
                                x.child(
                                  btn(
                                    `ref-edit-${idx}`,
                                    editing ? "Close" : "Replace",
                                    (_e, cx) => {
                                      if (editing) {
                                        this.editingRefKey = null;
                                      } else {
                                        this.editingRefKey = refKey;
                                        this.confirmRemoveRefKey = null;
                                        this.replaceModInput.set_value(ref.mod);
                                      }
                                      cx.notify();
                                    },
                                    { t, compact: true, disabled: busy },
                                  ),
                                ),
                              )
                              .when(ref.removable, (x) =>
                                x.child(
                                  btn(
                                    `ref-del-${idx}`,
                                    confirmingDel ? "Confirm?" : "Remove",
                                    (_e, cx) => {
                                      if (confirmingDel) {
                                        this.doRemoveRef(lay.name, ref, cx);
                                      } else {
                                        this.confirmRemoveRefKey = refKey;
                                        this.editingRefKey = null;
                                        cx.notify();
                                      }
                                    },
                                    { t, compact: true, danger: confirmingDel, disabled: busy },
                                  ),
                                ),
                              ),
                          ),
                        ),
                    )
                    .when(editing, (b) =>
                      b.child(
                        v_flex()
                          .gap(6)
                          .pt(4)
                          .border_t_1()
                          .border_color(t.border)
                          .child(
                            h_flex()
                              .gap(6)
                              .items_center()
                              .child(div().flex_1().child(fieldInput(this.replaceModInput, t)))
                              .child(btn(`ref-save-${idx}`, "Save", (_e, cx) => this.doReplaceRef(lay.name, ref, cx), { t, compact: true, primary: true, disabled: busy })),
                          )
                          .child(
                            h_flex()
                              .flex_wrap()
                              .gap(4)
                              .children(
                                this.inventory.mods
                                  .filter((m) => !m.isShipped || ["files", "changes", "agents", "spaces", "tabs", "pane"].includes(m.name))
                                  .map((m) =>
                                    filterPill(
                                      `ref-pick-${idx}-${m.name}`,
                                      m.name,
                                      this.replaceModInput.value() === m.name,
                                      (_e, cx) => {
                                        this.replaceModInput.set_value(m.name);
                                        cx.notify();
                                      },
                                      t,
                                    ),
                                  ),
                              ),
                          ),
                      ),
                    );
                })
              : [div().text_size(12).text_color(t.muted).child("No mod references found in this layout.")],
          ),
      );
  }

  // --- Add Mod View ---

  renderAddView(t) {
    const busy = Boolean(this.busyText);

    return v_flex()
      .id("add-view-scroll")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(20)
      .gap(16)
      .bg(t.background)
      .child(
        h_flex()
          .gap(8)
          .child(tabPill("add-tab-git", "Install from Git URL", this.addTab === "git", (_e, cx) => { this.addTab = "git"; cx.notify(); }, t))
          .child(tabPill("add-tab-local", "Link Local Folder", this.addTab === "local", (_e, cx) => { this.addTab = "local"; cx.notify(); }, t))
          .child(tabPill("add-tab-scaffold", "New Blank Mod", this.addTab === "scaffold", (_e, cx) => { this.addTab = "scaffold"; cx.notify(); }, t)),
      )
      .when(this.addTab === "git", (el) =>
        el.child(
          v_flex()
            .max_w(680)
            .p(16)
            .gap(12)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Install Mod from Git Repository"))
            .child(
              div()
                .text_size(12)
                .text_color(t.muted)
                .child(`Clones into ${this.settings.cloneBaseDir}/<repo>, auto-detects mod.json in root / mod/* / mods/*, and links into ~/.config/herdr-app/mods/.`),
            )
            .child(
              v_flex()
                .gap(5)
                .child(div().text_size(11.5).text_color(t.muted).child("Git URL"))
                .child(fieldInput(this.gitUrlInput, t)),
            )
            .child(
              v_flex()
                .gap(5)
                .child(div().text_size(11.5).text_color(t.muted).child("Custom mod name (optional, for single-mod repos)"))
                .child(fieldInput(this.gitNameInput, t)),
            )
            .child(
              h_flex()
                .gap(8)
                .child(btn("git-install-go", "Clone & Link", (_e, cx) => this.doInstallFromGit(cx), { t, primary: true, disabled: busy }))
                .child(btn("git-change-dir", "Change Clone Dir…", (_e, cx) => { this.view = "settings"; this.cloneDirInput.set_value(this.settings.cloneBaseDir); cx.notify(); }, { t })),
            ),
        ),
      )
      .when(this.addTab === "local", (el) =>
        el.child(
          v_flex()
            .max_w(680)
            .p(16)
            .gap(12)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Link Existing Local Mod Folder"))
            .child(
              div()
                .text_size(12)
                .text_color(t.muted)
                .child("Links an existing folder into ~/.config/herdr-app/mods/ using a symlink (or NTFS Junction on Windows without admin rights)."),
            )
            .child(
              h_flex()
                .gap(8)
                .items_center()
                .child(btn("local-browse", "Browse Folder…", (_e, cx) => this.doPickLocalFolder(cx), { t, disabled: busy }))
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .text_size(12)
                    .text_color(this.pickedLocalFolder ? t.foreground : t.dim)
                    .child(this.pickedLocalFolder ? tildePath(this.pickedLocalFolder) : "No folder selected"),
                ),
            )
            .when(this.pickedLocalCandidates.length > 0, (b) =>
              b.child(
                div()
                  .text_size(11.5)
                  .text_color(t.done)
                  .child(`Detected mod path: ${tildePath(this.pickedLocalCandidates[0].path)}`),
              ),
            )
            .child(
              v_flex()
                .gap(5)
                .child(div().text_size(11.5).text_color(t.muted).child("Mod name in mods/"))
                .child(fieldInput(this.localNameInput, t)),
            )
            .child(
              h_flex()
                .gap(8)
                .child(btn("local-link-go", "Create Link", (_e, cx) => this.doLinkLocalFolder(cx), { t, primary: true, disabled: busy || !this.pickedLocalFolder })),
            ),
        ),
      )
      .when(this.addTab === "scaffold", (el) =>
        el.child(
          v_flex()
            .max_w(680)
            .p(16)
            .gap(12)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Create New Blank Mod"))
            .child(
              div()
                .text_size(12)
                .text_color(t.muted)
                .child("Generates a starter mod.json + main.js with theme colors, checking() guard, and command palette registration."),
            )
            .child(
              v_flex()
                .gap(5)
                .child(div().text_size(11.5).text_color(t.muted).child("Mod name"))
                .child(fieldInput(this.scaffoldNameInput, t)),
            )
            .child(
              h_flex()
                .gap(6)
                .child(
                  filterPill(
                    "scaf-linked",
                    `In ${this.settings.cloneBaseDir}/<name> + Symlink (Recommended)`,
                    this.scaffoldInBaseDir,
                    (_e, cx) => { this.scaffoldInBaseDir = true; cx.notify(); },
                    t,
                  ),
                )
                .child(
                  filterPill(
                    "scaf-direct",
                    "Directly in mods/<name>",
                    !this.scaffoldInBaseDir,
                    (_e, cx) => { this.scaffoldInBaseDir = false; cx.notify(); },
                    t,
                  ),
                ),
            )
            .child(
              h_flex()
                .gap(8)
                .child(btn("scaf-go", "Create Mod", (_e, cx) => this.doScaffoldMod(cx), { t, primary: true, disabled: busy })),
            ),
        ),
      );
  }

  // --- Settings View ---

  renderSettingsView(t) {
    const ah = appHome();
    return v_flex()
      .id("settings-view-scroll")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(20)
      .gap(16)
      .bg(t.background)
      .child(
        v_flex()
          .max_w(680)
          .p(16)
          .gap(12)
          .rounded(8)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Mod Panel Settings"))
          .child(
            v_flex()
              .gap(5)
              .child(div().text_size(11.5).text_color(t.muted).child("Default Git clone & new-mod source directory"))
              .child(
                h_flex()
                  .gap(8)
                  .child(div().flex_1().child(fieldInput(this.cloneDirInput, t)))
                  .child(
                    btn(
                      "set-browse-dir",
                      "Browse…",
                      (_e, cx) => this.spawnAction(cx, async (asyncCx) => {
                        const f = await pickFolder({ prompt: "Choose Default Mods Repo Directory" });
                        if (f) {
                          this.cloneDirInput.set_value(tildePath(f));
                          asyncCx.notify();
                        }
                      }),
                      { t },
                    ),
                  )
                  .child(
                    btn(
                      "set-save-dir",
                      "Save",
                      (_e, cx) => {
                        const val = this.cloneDirInput.value().trim() || "~/code/herdr-mods";
                        this.saveSettings({ cloneBaseDir: val });
                        this.setBanner("success", `Saved default directory: ${val} (${expandHome(val)})`);
                        cx.notify();
                      },
                      { t, primary: true },
                    ),
                  ),
              ),
          ),
      )
      .child(
        v_flex()
          .max_w(680)
          .p(16)
          .gap(10)
          .rounded(8)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Herdr App Directories"))
          .child(this.renderKv("App Home", tildePath(ah), t))
          .child(this.renderKv("Mods Dir", tildePath(joinPath(ah, "mods")), t))
          .child(this.renderKv("Layouts Dir", tildePath(joinPath(ah, "layouts")), t))
          .child(
            h_flex()
              .flex_wrap()
              .gap(8)
              .child(btn("open-apphome", "Open App Home", (_e, cx) => this.spawnAction(cx, () => openInFileManager(ah)), { t }))
              .child(btn("open-modsdir", "Open mods/", (_e, cx) => this.spawnAction(cx, () => openInFileManager(joinPath(ah, "mods"))), { t }))
              .child(btn("open-layoutsdir", "Open layouts/", (_e, cx) => this.spawnAction(cx, () => openInFileManager(joinPath(ah, "layouts"))), { t }))
              .child(btn("open-settingsjson", "Open settings.json", (_e, cx) => this.spawnAction(cx, () => openFileExternal(joinPath(ah, "settings.json"))), { t }))
              .child(btn("open-keysjson", "Open keys.json", (_e, cx) => this.spawnAction(cx, () => openFileExternal(joinPath(ah, "keys.json"))), { t })),
          ),
      );
  }

  render() {
    const t = theme();
    const overlayId = props()?.overlay;
    const banner = this.renderBanner(t);

    let body;
    if (this.view === "layouts") body = this.renderLayoutsView(t);
    else if (this.view === "add") body = this.renderAddView(t);
    else if (this.view === "settings") body = this.renderSettingsView(t);
    else body = this.renderModsView(t);

    return v_flex()
      .id("herdr-mod-panel-root")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.removeState || this.cloneModState || this.cloneLayoutState || this.editingRefKey) {
            this.removeState = null;
            this.cloneModState = null;
            this.cloneLayoutState = null;
            this.editingRefKey = null;
            this.confirmRemoveRefKey = null;
            cx.notify();
            return;
          }
          if (overlayId) closeOverlay(overlayId);
        }
      })
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(12)
      .child(this.renderHeader(t))
      .when(Boolean(banner), (el) => el.child(banner))
      .child(body);
  }
}
