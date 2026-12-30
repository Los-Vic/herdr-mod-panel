// Mod inventory, installed.json classification, and personal layout reference inspection/editing.
import { appHome, layouts, readTextFile, writeTextFile, shared } from "herdr";
import {
  joinPath,
  normPath,
  listModEntries,
  getGitInfo,
  getHerdrStatus,
} from "./ops.js";

export const SETTINGS_KEY = "herdr-mod-panel:settings";

export function loadPanelSettings() {
  const saved = shared(SETTINGS_KEY);
  const obj = saved && typeof saved === "object" ? saved : {};
  return {
    cloneBaseDir: typeof obj.cloneBaseDir === "string" && obj.cloneBaseDir.trim()
      ? obj.cloneBaseDir.trim()
      : "~/code/herdr-mods",
    filter: typeof obj.filter === "string" ? obj.filter : "personal",
    showShippedLayouts: Boolean(obj.showShippedLayouts),
  };
}

export async function readInstalledManifest() {
  const raw = await readTextFile(joinPath(appHome(), "installed.json"));
  if (!raw) return { shippedMods: new Set(), shippedLayouts: new Set() };
  try {
    const data = JSON.parse(raw);
    const shippedMods = new Set();
    const shippedLayouts = new Set();
    for (const key of Object.keys(data || {})) {
      if (key.startsWith("layout:")) {
        shippedLayouts.add(key.slice("layout:".length));
      } else {
        shippedMods.add(key);
      }
    }
    return { shippedMods, shippedLayouts };
  } catch {
    return { shippedMods: new Set(), shippedLayouts: new Set() };
  }
}

export function extractLayoutRefs(tree) {
  const refs = [];
  const containers = [];
  if (!tree || typeof tree !== "object") return { refs, containers };

  if (typeof tree.terminal_menu === "string" && tree.terminal_menu) {
    refs.push({
      kind: "root_hook",
      hook: "terminal_menu",
      nodeId: "root.terminal_menu",
      mod: tree.terminal_menu,
      removable: true,
      replaceable: true,
    });
  }
  if (typeof tree.toast === "string" && tree.toast) {
    refs.push({
      kind: "root_hook",
      hook: "toast",
      nodeId: "root.toast",
      mod: tree.toast,
      removable: true,
      replaceable: true,
    });
  }
  if (Array.isArray(tree.link_handlers)) {
    tree.link_handlers.forEach((mod, idx) => {
      if (typeof mod === "string" && mod) {
        refs.push({
          kind: "link_handler",
          index: idx,
          nodeId: `link_handlers[${idx}]`,
          mod,
          removable: true,
          replaceable: true,
        });
      }
    });
  }

  function walk(node, parentId = null, parentType = null, path = []) {
    if (!node || typeof node !== "object") return;
    const nodeId = typeof node.id === "string" ? node.id : path.join(".") || "node";
    if (node.type === "stack" || node.type === "row" || node.type === "column") {
      containers.push({
        id: nodeId,
        type: node.type,
        childCount: Array.isArray(node.children) ? node.children.length : 0,
        active: node.active || null,
        hidden: Boolean(node.hidden),
      });
    }

    if (node.type === "block" && node.content && typeof node.content === "object") {
      if (typeof node.content.mod === "string" && node.content.mod) {
        refs.push({
          kind: "block",
          nodeId,
          parentId,
          parentType,
          path: [...path],
          mod: node.content.mod,
          props: node.content.props ?? null,
          hidden: Boolean(node.hidden),
          removable: Boolean(parentId),
          replaceable: true,
        });
      }
      const headerMod = node.content?.pane?.header?.content?.mod;
      if (typeof headerMod === "string" && headerMod) {
        refs.push({
          kind: "pane_header",
          nodeId,
          parentId,
          parentType,
          path: [...path],
          mod: headerMod,
          props: node.content.pane.header.content.props ?? null,
          removable: false,
          replaceable: true,
        });
      }
    }

    if (Array.isArray(node.children)) {
      node.children.forEach((child, i) => walk(child, nodeId, node.type, [...path, i]));
    }
  }

  walk(tree, null, null, []);
  return { refs, containers };
}

export async function loadAllLayouts(shippedLayouts) {
  const names = layouts();
  const activeName = typeof shared("layout") === "string" ? shared("layout") : null;
  const results = await Promise.all(
    names.map(async (name) => {
      const filePath = joinPath(appHome(), "layouts", `${name}.json`);
      const raw = await readTextFile(filePath);
      let json = null;
      let parseError = null;
      if (raw !== null) {
        try {
          json = JSON.parse(raw);
        } catch (e) {
          parseError = String(e);
        }
      }
      const { refs, containers } = json ? extractLayoutRefs(json) : { refs: [], containers: [] };
      const isShipped = shippedLayouts.has(name);
      return {
        name,
        title: (json && typeof json.title === "string" && json.title) || name,
        filePath,
        raw,
        json,
        parseError,
        isShipped,
        active: name === activeName,
        clonedFrom: json?.cloned_from || null,
        refs,
        containers,
      };
    }),
  );
  return results;
}

function findNodeByPath(tree, path) {
  let cur = tree;
  for (const idx of path) {
    if (!cur || !Array.isArray(cur.children) || idx < 0 || idx >= cur.children.length) return null;
    cur = cur.children[idx];
  }
  return cur;
}

function findNodeById(tree, id) {
  if (!tree || typeof tree !== "object") return null;
  if (tree.id === id) return tree;
  if (Array.isArray(tree.children)) {
    for (const c of tree.children) {
      const found = findNodeById(c, id);
      if (found) return found;
    }
  }
  return null;
}

function collectAllIds(tree, set = new Set()) {
  if (!tree || typeof tree !== "object") return set;
  if (typeof tree.id === "string") set.add(tree.id);
  if (Array.isArray(tree.children)) {
    for (const c of tree.children) collectAllIds(c, set);
  }
  return set;
}

async function mutatePersonalLayout(layoutName, mutator) {
  const { shippedLayouts } = await readInstalledManifest();
  if (shippedLayouts.has(layoutName)) {
    throw new Error(`'${layoutName}' is a shipped layout. Clone it first before editing.`);
  }
  const filePath = joinPath(appHome(), "layouts", `${layoutName}.json`);
  const raw = await readTextFile(filePath);
  if (raw === null) throw new Error(`Layout file not found: ${filePath}`);
  const tree = JSON.parse(raw);
  mutator(tree);
  const nextRaw = JSON.stringify(tree, null, 2) + "\n";
  await writeTextFile(filePath, nextRaw, raw);
  return filePath;
}

export async function replaceLayoutModRef(layoutName, ref, newModName) {
  const nextMod = String(newModName || "").trim();
  if (!nextMod) throw new Error("Replacement mod name is required.");
  return mutatePersonalLayout(layoutName, (tree) => {
    if (ref.kind === "root_hook") {
      tree[ref.hook] = nextMod;
      return;
    }
    if (ref.kind === "link_handler") {
      if (!Array.isArray(tree.link_handlers) || ref.index >= tree.link_handlers.length) {
        throw new Error("link_handlers entry no longer exists.");
      }
      tree.link_handlers[ref.index] = nextMod;
      return;
    }
    const node = findNodeByPath(tree, ref.path || []);
    if (!node) throw new Error(`Node '${ref.nodeId}' not found in layout.`);
    if (ref.kind === "block") {
      if (!node.content || typeof node.content !== "object") node.content = {};
      node.content.mod = nextMod;
      return;
    }
    if (ref.kind === "pane_header") {
      if (!node.content?.pane?.header?.content) {
        throw new Error(`Pane header not found on '${ref.nodeId}'.`);
      }
      node.content.pane.header.content.mod = nextMod;
      return;
    }
    throw new Error(`Unsupported reference kind: ${ref.kind}`);
  });
}

export async function removeLayoutModRef(layoutName, ref) {
  return mutatePersonalLayout(layoutName, (tree) => {
    if (ref.kind === "root_hook") {
      delete tree[ref.hook];
      return;
    }
    if (ref.kind === "link_handler") {
      if (!Array.isArray(tree.link_handlers)) return;
      tree.link_handlers.splice(ref.index, 1);
      if (tree.link_handlers.length === 0) delete tree.link_handlers;
      return;
    }
    if (ref.kind === "block") {
      const path = ref.path || [];
      if (path.length === 0) throw new Error("Cannot remove root layout node.");
      const parent = findNodeByPath(tree, path.slice(0, -1));
      const idx = path[path.length - 1];
      if (!parent || !Array.isArray(parent.children) || idx >= parent.children.length) {
        throw new Error(`Block '${ref.nodeId}' no longer exists.`);
      }
      const [removed] = parent.children.splice(idx, 1);
      if (parent.type === "stack" && parent.active === removed?.id) {
        parent.active = parent.children[0]?.id ?? null;
      }
      return;
    }
    throw new Error(`Cannot remove reference of kind '${ref.kind}'.`);
  });
}

export async function addModBlockToLayout(layoutName, containerId, modName, blockId = "") {
  const mod = String(modName || "").trim();
  if (!mod) throw new Error("Mod name is required.");
  return mutatePersonalLayout(layoutName, (tree) => {
    const container = findNodeById(tree, containerId);
    if (!container || !Array.isArray(container.children)) {
      throw new Error(`Container '${containerId}' not found in layout '${layoutName}'.`);
    }
    const usedIds = collectAllIds(tree);
    let id = String(blockId || "").trim() || mod;
    if (usedIds.has(id)) {
      let n = 2;
      while (usedIds.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    const block = {
      id,
      type: "block",
      content: {
        mod,
        props: { bare: true },
      },
    };
    if (container.type === "row" || container.type === "column") {
      block.size = { px: 300 };
    }
    container.children.push(block);
    if (container.type === "stack" && !container.active) {
      container.active = id;
    }
  });
}

export async function addLinkHandlerToLayout(layoutName, modName) {
  const mod = String(modName || "").trim();
  if (!mod) throw new Error("Mod name is required.");
  return mutatePersonalLayout(layoutName, (tree) => {
    if (!Array.isArray(tree.link_handlers)) tree.link_handlers = [];
    if (!tree.link_handlers.includes(mod)) tree.link_handlers.push(mod);
  });
}

function matchStatusErrors(modName, statusErrors) {
  if (!Array.isArray(statusErrors) || statusErrors.length === 0) return [];
  const needles = [
    `mods/${modName}`,
    `mods\\${modName}`,
    `mod '${modName}'`,
    `mod "${modName}"`,
    `${modName}/main.js`,
    `${modName}/mod.json`,
    `${modName}/link.js`,
  ];
  return statusErrors.filter((err) => {
    const text = typeof err === "string" ? err : JSON.stringify(err);
    return needles.some((n) => text.includes(n));
  });
}

export async function loadModInventory() {
  const modsDir = joinPath(appHome(), "mods");
  const [{ shippedMods, shippedLayouts }, entries, status] = await Promise.all([
    readInstalledManifest(),
    listModEntries(modsDir),
    getHerdrStatus(),
  ]);

  const layoutList = await loadAllLayouts(shippedLayouts);

  // Build map: modName -> [{ layout, title, isShipped, active, ref }]
  const refsByMod = new Map();
  for (const lay of layoutList) {
    for (const ref of lay.refs) {
      if (!refsByMod.has(ref.mod)) refsByMod.set(ref.mod, []);
      refsByMod.get(ref.mod).push({
        layout: lay.name,
        title: lay.title,
        isShipped: lay.isShipped,
        active: lay.active,
        ref,
      });
    }
  }

  const mods = await Promise.all(
    entries.map(async (entry) => {
      const isShipped = !entry.isLink && shippedMods.has(entry.name);
      const sourceKind = isShipped ? "shipped" : entry.isLink ? "linked" : "local";

      let modJson = null;
      let modJsonError = null;
      if (entry.hasModJson && !entry.broken) {
        const raw = await readTextFile(joinPath(entry.resolved, "mod.json"));
        if (raw !== null) {
          try {
            modJson = JSON.parse(raw);
          } catch (e) {
            modJsonError = String(e);
          }
        }
      }

      let gitInfo = null;
      if (!isShipped && !entry.broken) {
        try {
          gitInfo = await getGitInfo(entry.resolved);
        } catch {
          gitInfo = null;
        }
      }

      const layoutRefs = refsByMod.get(entry.name) || [];
      const errors = matchStatusErrors(entry.name, status.errors);
      if (modJsonError) errors.push(`mod.json: ${modJsonError}`);
      if (entry.broken) errors.push(`Broken link target: ${entry.target || entry.resolved}`);

      return {
        ...entry,
        sourceKind,
        isShipped,
        isSelf: entry.name === "herdr-mod-panel",
        title: (modJson && typeof modJson.title === "string" && modJson.title) || entry.name,
        place: (modJson && typeof modJson.place === "string" && modJson.place) || "none",
        hasOverlay: Boolean(modJson?.overlay || entry.hasMain),
        paletteCount: Array.isArray(modJson?.palette) ? modJson.palette.length : 0,
        linkRuleCount: Array.isArray(modJson?.link_handlers) ? modJson.link_handlers.length : 0,
        modJson,
        git: gitInfo,
        layoutRefs,
        errors,
      };
    }),
  );

  // Order: linked first, then local, then shipped; alphabetical within group.
  const order = { linked: 0, local: 1, shipped: 2 };
  mods.sort((a, b) => (order[a.sourceKind] - order[b.sourceKind]) || a.name.localeCompare(b.name));

  return {
    modsDir: normPath(modsDir),
    mods,
    layouts: layoutList,
    status,
    loadedAt: Date.now(),
  };
}
