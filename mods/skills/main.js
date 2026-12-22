// Skills: a dialog listing the Claude Code skills on this computer, grouped by where they live,
// with favourites and recents, warnings about each one, and a button that types /name into the terminal. The search is done by scan.py.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, run, shared, setShared, props, closeOverlay, theme, settings, readTextFile, writeTextFile, appHome } from "herdr";

const VIEWER = "file-viewer", OPEN = "file-viewer:open";
const GROUPS = [["fav", "Favoritas"], ["recent", "Recientes"], ["project", "Proyecto"], ["personal", "Personales"], ["plugins", "Plugins instalados"], ["catalog", "Catálogo (no instaladas)"]];
const PREVIEW_LINES = 300, RECENT = 6;
const usageFile = () => `${appHome()}/data/skills.json`;
const warns = (s) => (s.issues ?? []).filter(i => i.level === "warn");

// The focused pane's folder, where the project skills are looked for first.
function currentFolder() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  return pane?.cwd || f?.cwd || space?.folder || "";
}

export default class Skills extends View {
  init(_props, cx) {
    this.root = currentFolder();
    this.skills = []; this.home = ""; this.items = []; this.rows = []; this.sel = 0;
    this.folded = new Set(["catalog"]); this.onlyIssues = false;
    this.usage = { favs: [], used: {} }; this.usageRaw = null;
    this.status = "Buscando skills…"; this.preview = null; this.pseq = 0; this.busy = false;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Buscar por nombre, descripción o directorio…" });
    this.input.on("change", (_e, cx) => { this.sel = 0; this.arrange(); this.loadPreview(cx); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.insert(cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.load(cx);
    this.loadUsage(cx);
  }

  loadUsage(cx) {
    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(usageFile());
        this.usageRaw = raw;
        if (raw) { const u = JSON.parse(raw); this.usage = { favs: u.favs ?? [], used: u.used ?? {} }; }
      } catch (e) { /* no usage yet */ }
      this.arrange(); cx.notify();
    });
  }

  saveUsage(cx) {
    const text = JSON.stringify(this.usage, null, 1);
    cx.spawn(async (cx) => {
      try { await writeTextFile(usageFile(), text, this.usageRaw); this.usageRaw = text; }
      catch (e) {
        // Stale snapshot: take what is on disk and apply the change again on top of it.
        try { this.usageRaw = await readTextFile(usageFile()); await writeTextFile(usageFile(), text, this.usageRaw); this.usageRaw = text; }
        catch (e2) { this.status = `No se pudo guardar: ${String(e2?.message ?? e2)}`; cx.notify(); }
      }
    });
  }

  isFav(s) { return this.usage.favs.includes(s.file); }

  toggleFav(s, cx) {
    const favs = this.usage.favs;
    this.usage.favs = favs.includes(s.file) ? favs.filter(f => f !== s.file) : [...favs, s.file];
    this.arrange(); this.saveUsage(cx); cx.notify();
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python", ["-X", "utf8", `${appHome()}/mods/skills/scan.py`, this.root], { timeout: 60000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "scan.py falló");
        const data = JSON.parse(r.stdout);
        this.skills = data.skills; this.home = data.home;
        this.arrange();
        this.loadPreview(cx);
      } catch (e) { this.status = `No se pudieron leer las skills: ${String(e?.message ?? e)}`; }
      cx.notify();
    });
  }

  // The list as drawn: group headers and rows. A search looks in every group, folded or not.
  arrange() {
    const words = this.input.value().trim().toLowerCase().split(/\s+/).filter(Boolean);
    const searching = words.length > 0;
    const match = (s) => {
      const text = `${s.name} ${s.description} ${s.dir}`.toLowerCase();
      return words.every(w => text.includes(w));
    };
    const keep = (s) => !this.onlyIssues || warns(s).length > 0;
    const byFile = new Map(this.skills.map(s => [s.file, s]));
    this.items = []; this.rows = [];
    let total = 0;
    for (const [id, title] of GROUPS) {
      let mine;
      if (id === "fav") mine = searching ? [] : this.usage.favs.map(f => byFile.get(f)).filter(s => s && keep(s));
      else if (id === "recent") {
        mine = searching ? [] : Object.entries(this.usage.used).sort((a, b) => b[1].last - a[1].last)
          .map(([f]) => byFile.get(f)).filter(s => s && keep(s)).slice(0, RECENT);
      } else mine = this.skills.filter(s => s.group === id && keep(s) && match(s));
      if (!mine.length) continue;
      if (id !== "fav" && id !== "recent") total += mine.length;
      const open = searching || !this.folded.has(id);
      this.items.push({ header: id, title, count: mine.length, open });
      if (!open) continue;
      for (const skill of mine) {
        this.items.push({ skill, row: this.rows.length });
        this.rows.push(skill);
      }
    }
    this.sel = Math.min(this.sel, Math.max(0, this.rows.length - 1));
    const what = this.onlyIssues ? "con avisos" : "";
    this.status = total ? `${total} skill${total === 1 ? "" : "s"} ${what}`.trim() : "Sin resultados";
  }

  issueCount() { return this.skills.filter(s => warns(s).length).length; }

  short(path) {
    return this.home && path.toLowerCase().startsWith(this.home.toLowerCase()) ? "~" + path.slice(this.home.length) : path;
  }

  loadPreview(cx) {
    const skill = this.rows[this.sel];
    const seq = ++this.pseq;
    if (!skill) { this.preview = null; return; }
    if (this.preview?.file === skill.file) return;
    this.preview = { file: skill.file, lines: ["Cargando…"] };
    cx.spawn(async (cx) => {
      let lines;
      try {
        const text = await readTextFile(skill.file);
        lines = text === null ? ["El archivo ya no existe."] : text.split(/\r?\n/);
        if (lines.length > PREVIEW_LINES) lines = [...lines.slice(0, PREVIEW_LINES), "… (Enter abre el archivo completo)"];
      } catch (e) { lines = [`No se pudo leer: ${String(e?.message ?? e)}`]; }
      if (seq !== this.pseq) return;
      this.preview = { file: skill.file, lines };
      cx.notify();
    });
  }

  select(i, cx) {
    this.sel = i;
    this.loadPreview(cx);
    cx.notify();
  }

  move(by, cx) {
    if (!this.rows.length) return;
    const next = (this.sel + by + this.rows.length) % this.rows.length;
    this.scroll.scroll_to_item(this.items.findIndex(it => it.row === next));
    this.select(next, cx);
  }

  // Types /name into the terminal that had focus: the text goes through the clipboard and a paste,
  // so nothing is sent until the person presses Enter.
  insert(cx) {
    const now = Date.now();
    if (now - (this.lastInsert ?? 0) < 300) return; // Enter can arrive from the input and the key handler
    this.lastInsert = now;
    const skill = this.rows[this.sel];
    if (!skill) return;
    const used = this.usage.used[skill.file] ?? { n: 0 };
    this.usage.used[skill.file] = { n: used.n + 1, last: Date.now() };
    this.saveUsage(cx);
    cx.write_to_clipboard(`/${skill.name} `);
    closeOverlay(props()?.overlay);
    run("terminal.paste");
  }

  // SKILL.md in a file-viewer tab, the same bookkeeping as my-files: an open tab is reused.
  open(cx) {
    const skill = this.rows[this.sel];
    if (!skill || this.busy) return;
    this.busy = true;
    const file = skill.file, key = `|${file}`, overlay = props()?.overlay;
    const open = { ...(shared(OPEN) ?? {}) }, entry = open[key], tab = typeof entry === "string" ? entry : entry?.tab;
    const hasViewer = panes().some(p => p.tab === tab && p.mod === VIEWER);
    if (tab && hasViewer) { closeOverlay(overlay); run("tab.select", { id: tab }); return; }
    if (entry) { delete open[key]; setShared(OPEN, open); }
    const before = new Set(panes().filter(p => p.mod === VIEWER).map(p => p.pane));
    run("tab.new", { name: `${skill.name} · SKILL.md`, mod: VIEWER, props: { file, on: null } });
    const claim = (n) => (cx) => {
      const fresh = panes().find(p => p.mod === VIEWER && !before.has(p.pane));
      if (fresh) { setShared(OPEN, { ...(shared(OPEN) ?? {}), [key]: { tab: fresh.tab, root: skill.dir } }); closeOverlay(overlay); }
      else if (n < 20) cx.timer.after(100, claim(n + 1));
      else closeOverlay(overlay);
    };
    cx.timer.after(50, claim(0));
  }

  copy(text, what, cx) {
    cx.write_to_clipboard(text);
    this.status = `Copiado: ${what}`;
    cx.notify();
  }

  folder(skill, cx) {
    // explorer.exe wants backslashes, and exits with 1 even when it worked.
    const path = skill.dir.split("/").join(String.fromCharCode(92));
    cx.spawn(async (cx) => {
      try { await exec("explorer", [path]); }
      catch (e) { this.status = `No se pudo abrir la carpeta: ${String(e?.message ?? e)}`; cx.notify(); }
    });
  }

  button(t, id, label, action, primary = false) {
    const b = h_flex().id(id).h(26).px(10).flex_none().items_center().rounded(6).border_1()
      .text_size(11.5).cursor_pointer().on_click((_e, cx) => action(cx)).child(label);
    return primary
      ? b.border_color(t.accent).bg(t.accent).text_color(t.accent_foreground).font_bold().hover(s => s.opacity(0.88))
      : b.border_color(t.border).hover(s => s.bg(t.hover));
  }

  listItem(t, item) {
    if (item.header) {
      return h_flex().id(`sk-group-${item.header}`).w_full().h(28).flex_none().px(8).gap(6).items_center().rounded(6).cursor_pointer()
        .text_size(11).text_color(t.dim).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          this.folded.has(item.header) ? this.folded.delete(item.header) : this.folded.add(item.header);
          this.sel = 0; this.arrange(); this.loadPreview(cx); cx.notify();
        })
        .child(div().w(12).flex_none().child(item.open ? "▾" : "▸"))
        .child(div().flex_1().child(item.title))
        .child(div().flex_none().child(String(item.count)));
    }
    const s = item.skill, bad = warns(s).length, fav = this.isFav(s);
    return h_flex().id(`sk-row-${item.row}`).w_full().h(44).flex_none().pl(24).pr(8).gap(6).items_center().rounded(6).cursor_pointer()
      .when(item.row === this.sel, el => el.bg(t.selected)).hover(el => el.bg(t.hover))
      .on_click((_e, cx) => this.select(item.row, cx))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(12.5).child(s.name))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child(this.short(s.dir))))
      .when(bad > 0, el => el.child(div().flex_none().text_size(11).text_color(t.blocked).child(`⚠ ${bad}`)))
      .when(fav, el => el.child(div().flex_none().text_size(12).text_color(t.accent).child("★")));
  }

  detail(t) {
    const box = v_flex().flex_1().min_w(0).h_full().min_h(0).overflow_hidden().rounded(8).border_1().border_color(t.border).bg(t.background);
    const s = this.rows[this.sel];
    if (!s) return box.child(div().p(12).text_size(12).text_color(t.dim).child("Selecciona una skill"));
    const label = (GROUPS.find(g => g[0] === s.group) ?? [])[1] ?? "";
    const fav = this.isFav(s), used = this.usage.used[s.file], issues = s.issues ?? [];
    return box
      .child(v_flex().flex_none().p(12).gap(8).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(15).font_bold().child(s.name))
          .child(div().flex_none().px(7).py(2).rounded(5).border_1().border_color(t.border).text_size(10.5).text_color(t.dim).child(label)))
        .when(Boolean(s.description), el => el.child(div().text_size(12).text_color(t.muted).child(s.description)))
        .when(issues.length > 0, el => el.child(v_flex().gap(3).p(8).rounded(6).border_1().border_color(t.border).bg(t.popover)
          .children(issues.map(i => div().text_size(11.5).text_color(i.level === "warn" ? t.blocked : t.dim)
            .child(`${i.level === "warn" ? "⚠" : "ℹ"} ${i.text}`)))))
        .child(div().text_size(11).text_color(t.dim).child(`Directorio${used ? ` · usada ${used.n} ${used.n === 1 ? "vez" : "veces"} desde aquí` : ""}`))
        .child(div().text_size(11.5).child(s.dir))
        .child(h_flex().gap(6).flex_wrap()
          .child(this.button(t, "sk-insert", `Insertar /${s.name}`, cx => this.insert(cx), true))
          .child(this.button(t, "sk-fav", fav ? "★ Quitar favorita" : "☆ Favorita", cx => this.toggleFav(s, cx)))
          .child(this.button(t, "sk-open", "Abrir SKILL.md", cx => this.open(cx)))
          .child(this.button(t, "sk-folder", "Abrir carpeta", cx => this.folder(s, cx)))
          .child(this.button(t, "sk-copy-dir", "Copiar ruta", cx => this.copy(s.dir, "ruta", cx)))
          .child(this.button(t, "sk-copy-name", "Copiar /nombre", cx => this.copy(`/${s.name}`, `/${s.name}`, cx)))))
      .child(v_flex().id("sk-preview").flex_1().min_h(0).overflow_y_scrollbar()
        .child(v_flex().p(12).flex_none().w_full().text_size(11.5).font_family(settings().font_family)
          .children((this.preview?.lines ?? []).map(line => div().w_full().flex_none().min_h(16).whitespace_normal().child(line || " ")))));
  }

  render(cx) {
    const t = theme(), bad = this.issueCount();
    return v_flex().id("skills").track_focus(this.handle).size_full().min_h(0).overflow_hidden().p(14).gap(10).bg(t.popover).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => {
        const ctrl = e.modifiers?.control || e.modifiers?.platform;
        if (e.key === "escape") { closeOverlay(props()?.overlay); cx.stop_propagation(); }
        else if (e.key === "down") { this.move(1, cx); cx.stop_propagation(); }
        else if (e.key === "up") { this.move(-1, cx); cx.stop_propagation(); }
        else if (e.key === "enter") { ctrl ? this.open(cx) : this.insert(cx); cx.stop_propagation(); }
        else if (ctrl && e.key === "d") { const s = this.rows[this.sel]; if (s) this.toggleFav(s, cx); cx.stop_propagation(); }
        else if (ctrl && e.key === "o") { this.open(cx); cx.stop_propagation(); }
      })
      .child(h_flex().gap(8).items_center().flex_none()
        .child(div().flex_none().text_size(13).font_bold().child("Skills"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim).child(this.root))
        .child(h_flex().id("sk-issues").h(24).px(9).flex_none().items_center().rounded(6).border_1().text_size(11.5).cursor_pointer()
          .border_color(this.onlyIssues ? t.blocked : t.border).when(this.onlyIssues, el => el.bg(t.selected))
          .text_color(bad ? t.blocked : t.dim).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.onlyIssues = !this.onlyIssues; this.sel = 0; this.arrange(); this.loadPreview(cx); cx.notify(); })
          .child(`⚠ Con avisos (${bad})`)))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground).flex_none())
      .child(h_flex().flex_1().min_h(0).gap(10).overflow_hidden()
        .child(v_flex().id("sk-list").w(390).h_full().flex_none().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).gap(1)
          .children(this.items.map(item => this.listItem(t, item))))
        .child(this.detail(t)))
      .child(h_flex().gap(10).items_center().flex_none().text_size(11).text_color(t.dim)
        .child(div().flex_1().child(this.status))
        .child(div().child("↑↓ mover · Enter insertar · Ctrl+O abrir SKILL.md · Ctrl+D favorita · Esc cerrar")));
  }
}
