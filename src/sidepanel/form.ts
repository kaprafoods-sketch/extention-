/** Renders the capture form from the field schema and keeps the values in step with the inputs. */
import {
  FIELDS, SECTIONS, emptyValues, type FieldDef, type FormValue, type FormValues,
} from "../shared/fields";
import type { FieldSource } from "../shared/storage";
import { splitList } from "../shared/util";
import { computedCtc, isVisible, type FieldErrors } from "../shared/validate";
import { h } from "./dom";

interface Control {
  el: HTMLElement;
  get(): FormValue;
  set(v: FormValue): void;
  focus(): void;
  setDisabled?(off: boolean): void;
}

interface Row { wrap: HTMLElement; error: HTMLElement; badge: HTMLElement; slot: HTMLElement; control: Control }

const REQUIRED_MARK: Record<string, string> = {
  lastName: "*", email: "*", skills: "*", currentCTC: "*", ugDegree: "* UG or PG",
};
const SOURCE_LABEL: Record<FieldSource, string> = { cv: "from CV", page: "from page", typed: "" };

export class FormView {
  readonly el: HTMLFormElement;
  private values: FormValues = emptyValues();
  private rows = new Map<string, Row>();

  constructor(private onInput: (key: string) => void) {
    this.el = h("form", { class: "form", novalidate: true, onsubmit: (e: Event) => e.preventDefault() });
    for (const section of SECTIONS) {
      const grid = h("div", { class: "grid" });
      for (const def of FIELDS.filter((f) => f.section === section.id)) grid.append(this.buildRow(def));
      this.el.append(h("section", { class: "section" }, h("h2", {}, section.title), grid));
    }
    this.refreshDerived();
  }

  getValues(): FormValues {
    return structuredClone(this.values);
  }

  setValues(v: FormValues): void {
    this.values = { ...emptyValues(), ...structuredClone(v) };
    for (const [key, row] of this.rows) row.control.set(this.values[key] ?? "");
    this.refreshDerived();
  }

  setValue(key: string, v: FormValue): void {
    this.values[key] = v;
    this.rows.get(key)?.control.set(v);
    this.refreshDerived();
  }

  setErrors(errors: FieldErrors): void {
    for (const [key, row] of this.rows) {
      const msg = errors[key] ?? "";
      row.error.textContent = msg;
      row.wrap.classList.toggle("has-error", !!msg);
    }
  }

  clearErrors(keys: readonly string[]): void {
    for (const key of keys) {
      const row = this.rows.get(key);
      if (!row) continue;
      row.error.textContent = "";
      row.wrap.classList.remove("has-error");
    }
  }

  setSources(sources: Record<string, FieldSource>): void {
    for (const [key, row] of this.rows) {
      const src = sources[key];
      row.badge.textContent = src ? SOURCE_LABEL[src] : "";
      row.wrap.classList.toggle("prefilled", src === "cv" || src === "page");
    }
  }

  /** A place under a field for extra status, e.g. the duplicate check under Email. */
  slot(key: string): HTMLElement {
    return this.rows.get(key)!.slot;
  }

  focusFirstError(): void {
    for (const def of FIELDS) {
      const row = this.rows.get(def.key)!;
      if (!row.wrap.classList.contains("has-error") || row.wrap.hidden) continue;
      row.wrap.scrollIntoView({ block: "center", behavior: "smooth" });
      row.control.focus();
      return;
    }
  }

  private buildRow(def: FieldDef): HTMLElement {
    const control = buildControl(def, () => {
      this.values[def.key] = control.get();
      const row = this.rows.get(def.key)!;
      row.error.textContent = "";
      row.wrap.classList.remove("has-error");
      this.refreshDerived();
      this.onInput(def.key);
    });
    const id = `f-${def.key}`;
    const input = control.el.matches("input,select,textarea") ? control.el : control.el.querySelector("input,select,textarea");
    if (input) input.id = id;
    const badge = h("span", { class: "badge" });
    const mark = REQUIRED_MARK[def.key];
    const error = h("div", { class: "error", role: "alert" });
    const slot = h("div", { class: "slot" });
    const wrap = h("div", { class: `field${def.half ? " half" : ""}`, "data-key": def.key },
      h("div", { class: "label-row" },
        h("label", { htmlFor: id }, def.label, mark ? h("span", { class: "req" }, ` ${mark}`) : null),
        badge),
      control.el,
      def.hint ? h("div", { class: "hint" }, def.hint) : null,
      error, slot);
    this.rows.set(def.key, { wrap, error, badge, slot, control });
    return wrap;
  }

  /** Things that follow from other fields: conditional rows and the worked-out total CTC. */
  private refreshDerived(): void {
    for (const def of FIELDS) {
      if (def.showIf) this.rows.get(def.key)!.wrap.hidden = !isVisible(def, this.values);
    }
    const ctc = this.rows.get("currentCTC");
    if (!ctc) return;
    const total = computedCtc(this.values);
    ctc.control.setDisabled?.(total !== null);
    if (total !== null) {
      this.clearErrors(["currentCTC"]);
      this.values.currentCTC = String(total);
      ctc.control.set(String(total));
    }
  }
}

function buildControl(def: FieldDef, changed: () => void): Control {
  switch (def.kind) {
    case "select":
    case "bool": {
      const opts = def.kind === "bool"
        ? [["", "—"], ["true", "Yes"], ["false", "No"]]
        : [["", "—"], ...def.options!.map((o) => [o, o])];
      const el = h("select", { onchange: changed }, ...opts.map(([v, t]) => h("option", { value: v }, t)));
      return { el, get: () => el.value, set: (v) => { el.value = String(v); }, focus: () => el.focus() };
    }
    case "multi": {
      const picked = new Set<string>();
      const buttons = def.options!.map((o) => h("button", {
        type: "button", class: "chip", "aria-pressed": "false",
        onclick: () => { if (picked.has(o)) picked.delete(o); else picked.add(o); paint(); changed(); },
      }, o));
      const paint = () => buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(picked.has(def.options![i]!))));
      const el = h("div", { class: "chips", role: "group", "aria-label": def.label }, ...buttons);
      return {
        el,
        get: () => def.options!.filter((o) => picked.has(o)),
        set: (v) => { picked.clear(); for (const i of Array.isArray(v) ? v : []) picked.add(i); paint(); },
        focus: () => buttons[0]?.focus(),
      };
    }
    case "tags": {
      const el = h("textarea", { rows: 2, placeholder: def.placeholder ?? "", oninput: changed });
      return {
        el,
        get: () => splitList(el.value),
        set: (v) => { el.value = Array.isArray(v) ? v.join(", ") : String(v); },
        focus: () => el.focus(),
      };
    }
    case "duration": {
      const num = (max: number, label: string) =>
        h("input", { type: "number", min: 0, max, step: 1, inputMode: "numeric", "aria-label": `${def.label} ${label}`, oninput: changed });
      const yrs = num(50, "years");
      const mos = num(11, "months");
      const el = h("div", { class: "duration" }, yrs, h("span", {}, "yr"), mos, h("span", {}, "mo"));
      return {
        el,
        get: () => {
          if (yrs.value.trim() === "" && mos.value.trim() === "") return "";
          return String(Number(yrs.value || 0) * 12 + Number(mos.value || 0));
        },
        set: (v) => {
          const n = v === "" || Array.isArray(v) ? NaN : Number(v);
          yrs.value = Number.isFinite(n) ? String(Math.floor(n / 12)) : "";
          mos.value = Number.isFinite(n) ? String(n % 12) : "";
        },
        focus: () => yrs.focus(),
      };
    }
    case "textarea": {
      const el = h("textarea", { rows: 3, maxLength: def.maxLen, oninput: changed });
      return { el, get: () => el.value, set: (v) => { el.value = String(v); }, focus: () => el.focus() };
    }
    default: {
      const numeric = def.kind === "number" || def.kind === "int";
      const el = h("input", {
        type: numeric ? "number" : def.kind === "date" ? "date" : def.kind === "email" ? "email" : "text",
        inputMode: def.kind === "tel" ? "tel" : def.kind === "url" ? "url" : undefined,
        step: def.kind === "number" ? "any" : def.kind === "int" ? 1 : undefined,
        placeholder: def.placeholder ?? "",
        maxLength: !numeric && def.maxLen ? def.maxLen : undefined,
        autocomplete: "off",
        spellcheck: false,
        oninput: changed,
      });
      return {
        el,
        get: () => el.value,
        set: (v) => { el.value = String(v); },
        focus: () => el.focus(),
        setDisabled: (off) => { el.disabled = off; },
      };
    }
  }
}
