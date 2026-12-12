/**
 * Axecleft's Curios — scribing a scroll's spell into a spellbook (1.14.11).
 *
 * SRD, Adding Spells to a Wizard's Spellbook: a wizard can copy an arcane spell from a scroll into his spellbook. He must
 * decipher it first (Spellcraft DC 20 + spell level; automatic with read magic or once deciphered), then succeed on a
 * Spellcraft check DC 15 + spell level. Success: the spell goes into the spellbook and the scroll's spell is used up (its
 * magic goes into the book). Failure: the scroll is kept, but he can't try that spell again until he has another rank in
 * Spellcraft. Copying takes 24 hours, and a page per spell level (one for a 0-level spell) at 100 gp a page.
 *
 * A "Scribe" button on the sheet of a scroll an actor carries. The spell is the scroll's own (Curios' flags: the spell and its
 * list), or found by the scroll's name in the Spell sources. api.scribe(actor, scroll) does the same from a macro.
 */
import * as D from "./curios-d35e.js";

const { MOD, normName } = D;
const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FAIL_FLAG = "scribeFailed"; // actor flags.<MOD>.scribeFailed.<spell key> = Spellcraft ranks when it failed

export const isScroll = (item) => item?.type === "consumable" && (item.system?.consumableType === "scroll" || item.flags?.[MOD]?.kind === "scroll");

/** The spellbooks a spell can be copied into: prepared casters' books that aren't psionic or spontaneous. */
function copyBooks(actor) {
  return D.spellbooksOf(actor).filter((b) => !b.usePowerPoints && !b.spontaneous && (b.cls || b.name));
}

/** The scroll's spell: { hit, name, list } (hit from the Spell sources), or null. */
async function scrollSpell(api, scroll) {
  await api.loaded;
  const f = scroll.flags?.[MOD] ?? {};
  let name = f.spell ?? null;
  if (!name) {
    // "Scroll of Fireball (CL 5)", "Parchemin de Boule de feu": the words after "of"/"de", without the caster level
    const raw = String(scroll.system?.identifiedName || scroll.name).replace(/\s*\((?:CL|NLS|ML)[^)]*\)\s*$/i, "");
    const m = raw.match(/^(?:scroll|parchemin|rouleau)\s+(?:of|de|d')\s*(.+)$/i);
    name = (m ? m[1] : raw).trim();
  }
  await api.spells.index();
  const hit = (await api.spells.find(name)) ?? (await api.spells.find(api.spells.resolveName(name) ?? ""));
  if (!hit) return null;
  const list = f.list ?? scroll.system?.scrollType ?? (hit.facts.arcane !== null ? "arcane" : "divine");
  return { hit, name: hit.display ?? hit.name, list };
}

/** The spell's level for a spellbook's class (its class list), or its arcane level. */
function levelFor(hit, book) {
  const want = normName(D.classEn(book.cls || book.name));
  const row = hit.facts.classes.find(([c]) => { const n = normName(c); return n === want || want.includes(n) || n.includes(want); });
  return row ? row[1] : hit.facts.arcane;
}

/** Pay gp from the actor's coins (gold first, then platinum, silver, copper, with change). false if it can't. */
async function pay(actor, gp) {
  const c = foundry.utils.deepClone(actor.system?.currency ?? {});
  const cp = { pp: 1000, gp: 100, sp: 10, cp: 1 };
  const have = Object.entries(cp).reduce((s, [k, v]) => s + (Number(c[k]) || 0) * v, 0);
  let owe = Math.round(gp * 100);
  if (have < owe) return false;
  for (const k of ["gp", "pp", "sp", "cp"]) {
    const n = Number(c[k]) || 0;
    const use = Math.min(n, Math.ceil(owe / cp[k]));
    c[k] = n - use;
    owe -= use * cp[k];
    if (owe <= 0) break;
  }
  // change back in the smallest coins that fit
  let back = -owe;
  for (const k of ["gp", "sp", "cp"]) { const n = Math.floor(back / cp[k]); c[k] = (Number(c[k]) || 0) + n; back -= n * cp[k]; }
  await actor.update({ "system.currency": c });
  return true;
}

export async function scribe(api, actor, scroll) {
  const t = D.t;
  if (!actor || !scroll) return;
  if (!actor.isOwner) return ui.notifications.warn(t("You don't own {name}.", { name: actor.name }));
  const books = copyBooks(actor);
  if (!books.length) return ui.notifications.warn(t("{name} has no spellbook to copy spells into (a prepared arcane caster's).", { name: actor.name }));
  const sp = await scrollSpell(api, scroll);
  if (!sp) return ui.notifications.warn(t("The spell on {scroll} isn't in your Spell sources.", { scroll: scroll.name }));
  if (sp.list === "divine") return ui.notifications.warn(t("{scroll} is a divine scroll: only arcane spells can be copied into a spellbook.", { scroll: scroll.name }));

  const skill = actor.system?.skills?.spl ?? {};
  const ranks = Number(skill.rank) || 0;
  const mod = Number(skill.mod) || 0;
  const key = normName(sp.hit.name).replace(/\s+/g, "-");
  const failedAt = actor.flags?.[MOD]?.[FAIL_FLAG]?.[key];
  const blocked = failedAt !== undefined && ranks <= Number(failedAt);

  const bookOpts = books.map((b) => {
    const lv = levelFor(sp.hit, b);
    const has = actor.items.some((i) => i.type === "spell" && i.system?.spellbook === b.key && normName(D.enName?.(i) ?? i.name) === normName(sp.hit.name));
    return { ...b, level: lv, has };
  });
  const first = bookOpts.find((b) => b.level !== null && b.level !== undefined && !b.has) ?? bookOpts[0];
  const S = { row: "display:grid;grid-template-columns:150px 1fr;gap:6px;align-items:center;margin:3px 0;", note: "font-size:11px;opacity:0.75;margin:4px 0;" };
  const content = `<div class="curios-scribe">
    <p><b>${esc(sp.name)}</b> ${t("from")} ${esc(scroll.name)}</p>
    <div style="${S.row}"><label>${t("Spellbook")}</label><select name="book">${bookOpts.map((b) => `<option value="${esc(b.key)}" ${b === first ? "selected" : ""}>${esc(b.name)}${b.level === null || b.level === undefined ? ` — ${esc(t("not on its list"))}` : ` — ${esc(t("level {n}", { n: b.level }))}`}${b.has ? ` — ${esc(t("already in it"))}` : ""}</option>`).join("")}</select></div>
    <div style="${S.row}"><label>${t("Deciphered")}</label><label><input type="checkbox" name="deciphered"> ${t("already (or read magic)")}</label></div>
    <div style="${S.row}"><label>${t("Spellcraft")}</label><select name="roll"><option value="roll">${t("Roll ({mod})", { mod: mod >= 0 ? `+${mod}` : mod })}</option><option value="take10">${t("Take 10 ({n})", { n: 10 + mod })}</option>${game.user.isGM ? `<option value="auto">${t("Succeeds (GM)")}</option>` : ""}</select></div>
    <div style="${S.row}"><label>${t("Ink and pages")}</label><label><input type="checkbox" name="pay" checked> <span data-cost></span></label></div>
    ${ranks < 1 ? `<p style="${S.note}">⚠ ${t("{name} has no ranks in Spellcraft (trained only).", { name: actor.name })}</p>` : ""}
    ${blocked ? `<p style="${S.note}">⚠ ${t("{name} failed to copy this spell and can't try again until gaining a rank in Spellcraft.", { name: actor.name })}</p>` : ""}
    <p style="${S.note}">${t("SRD: decipher the scroll (Spellcraft DC 20 + spell level, unless already deciphered), then copy it (Spellcraft DC 15 + spell level). Success puts the spell in the book and uses up the scroll; failure keeps the scroll. Copying takes 24 hours and a page per spell level (one for a 0-level spell) at 100 gp a page.")}</p>
  </div>`;
  const levelOf = (k) => bookOpts.find((b) => b.key === k)?.level ?? 0;
  const render = (root) => {
    if (!root) return;
    const show = () => { const lv = Number(levelOf(root.querySelector("[name=book]").value)) || 0; root.querySelector("[data-cost]").textContent = t("{gp} gp ({n} page(s))", { gp: Math.max(1, lv) * 100, n: Math.max(1, lv) }); };
    root.querySelector("[name=book]")?.addEventListener("change", show);
    show();
  };
  const res = await fallbackDialog(t("Scribe: {spell}", { spell: sp.name }), content, render);
  if (!res || typeof res !== "object") return;

  const book = bookOpts.find((b) => b.key === res.book);
  const level = book?.level;
  if (level === null || level === undefined) return ui.notifications.warn(t("{spell} isn't on the {book} list.", { spell: sp.name, book: book?.name ?? "" }));
  if (book.has) return ui.notifications.warn(t("{spell} is already in {book}.", { spell: sp.name, book: book.name }));
  if (blocked && res.roll !== "auto") return ui.notifications.warn(t("{name} failed to copy this spell and can't try again until gaining a rank in Spellcraft.", { name: actor.name }));
  const cost = Math.max(1, level) * 100;
  if (res.pay && !(await pay(actor, cost))) return ui.notifications.warn(t("{name} can't pay {gp} gp for the ink.", { name: actor.name, gp: cost }));

  // the checks
  const lines = [];
  const check = async (dc, label) => {
    if (res.roll === "auto") { lines.push(`${label}: ${t("succeeds (GM)")}`); return true; }
    const r = res.roll === "take10" ? { total: 10 + mod, formula: `10 + ${mod}` } : await new Roll(`1d20 + ${mod}`).evaluate();
    const ok = r.total >= dc;
    lines.push(`${label}: ${r.total} ${t("vs DC {dc}", { dc })} ${ok ? "✅" : "❌"}`);
    return ok;
  };
  let ok = res.deciphered || (await check(20 + level, t("Decipher")));
  if (ok) ok = await check(15 + level, t("Copy"));

  if (!ok) {
    await actor.update({ [`flags.${MOD}.${FAIL_FLAG}.${key}`]: ranks });
    if (res.pay) lines.push(t("The ink ({gp} gp) is spent.", { gp: cost }));
  } else {
    const src = await game.packs.get(sp.hit.pack)?.getDocument(sp.hit.id);
    if (!src) return ui.notifications.error(t("{spell} couldn't be read from its compendium.", { spell: sp.name }));
    const data = src.toObject();
    delete data._id;
    foundry.utils.mergeObject(data, { system: { spellbook: book.key, level, preparation: { preparedAmount: 0, maxAmount: 0 } } });
    foundry.utils.setProperty(data, "flags.core.sourceId", src.uuid);
    foundry.utils.setProperty(data, `flags.${MOD}.scribedFrom`, scroll.name);
    await actor.createEmbeddedDocuments("Item", [data]);
    if (failedAt !== undefined) await actor.update({ [`flags.${MOD}.${FAIL_FLAG}.-=${key}`]: null });
    // the scroll's magic goes into the book
    const qty = Number(scroll.system?.quantity) || 1;
    if (qty > 1) await scroll.update({ "system.quantity": qty - 1 });
    else await scroll.delete();
    lines.push(t("{spell} is copied into {book} (level {n}); the scroll is used up.", { spell: sp.name, book: book.name, n: level }));
    if (res.pay) lines.push(t("{gp} gp of ink, {n} page(s); 24 hours.", { gp: cost, n: Math.max(1, level) }));
  }
  ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<h3>${esc(t("Scribe: {spell}", { spell: sp.name }))}</h3><p>${lines.map(esc).join("<br>")}</p>${ok ? "" : `<p>${esc(t("Failed: the scroll is kept, but {name} can't try this spell again until gaining a rank in Spellcraft.", { name: actor.name }))}</p>`}` });
}

/** A plain dialog (v13+ DialogV2, or v11 Dialog) when Curios has none of its own. */
async function fallbackDialog(title, content, render) {
  const read = (root) => ({ book: root.querySelector("[name=book]").value, deciphered: root.querySelector("[name=deciphered]").checked,
    roll: root.querySelector("[name=roll]").value, pay: root.querySelector("[name=pay]").checked });
  const V2 = foundry.applications?.api?.DialogV2;
  if (V2) {
    return V2.wait({ window: { title }, position: { width: 480 }, content, rejectClose: false,
      render: (ev, d) => render((d ?? ev?.target)?.element),
      buttons: [{ action: "ok", label: D.t("Scribe"), icon: "fas fa-feather-pointed", default: true, callback: (ev, b) => read(b.form ?? b.closest(".application")) },
        { action: "cancel", label: D.t("Cancel"), icon: "fas fa-xmark" }] });
  }
  return new Promise((resolve) => new Dialog({ title, content, default: "ok", render: (h) => render(h[0] ?? h), close: () => resolve(null),
    buttons: { ok: { label: D.t("Scribe"), callback: (h) => resolve(read(h[0] ?? h)) }, cancel: { label: D.t("Cancel"), callback: () => resolve(null) } } },
  { width: 480 }).render(true));
}

/** The Scribe button on a carried scroll's sheet (D35E's item sheets are AppV1 on v11 and v14). */
export function registerScribeHooks(api) {
  api.scribe = (actor, scroll) => scribe(api, actor, scroll);
  const button = (item) => item?.actor && isScroll(item) && copyBooks(item.actor).length && item.actor.isOwner;
  Hooks.on("getItemSheetHeaderButtons", (sheet, buttons) => {
    const item = sheet.item ?? sheet.document ?? sheet.object;
    if (!button(item)) return;
    buttons.unshift({ label: D.t("Scribe"), class: "curios-scribe", icon: "fas fa-feather-pointed", onclick: () => scribe(api, item.actor, item) });
  });
  Hooks.on("getHeaderControlsApplicationV2", (app, controls) => {
    const item = app.document;
    if (item?.documentName !== "Item" || !button(item)) return;
    controls.push({ icon: "fas fa-feather-pointed", label: D.t("Scribe"), action: "curiosScribe", onClick: () => scribe(api, item.actor, item) });
  });
}
