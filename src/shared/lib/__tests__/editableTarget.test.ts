import { describe, expect, it } from "vitest";

import { isEditableTarget, takesText } from "../editableTarget";

describe("isEditableTarget", () => {
  it.each(["input", "textarea", "select"])("claims a <%s>", (tag) => {
    expect(isEditableTarget(document.createElement(tag))).toBe(true);
  });

  it("claims a contenteditable region", () => {
    const div = document.createElement("div");
    div.contentEditable = "true";
    document.body.appendChild(div);
    expect(isEditableTarget(div)).toBe(true);
    div.remove();
  });

  it("leaves buttons, plain elements and non-elements to the app", () => {
    expect(isEditableTarget(document.createElement("button"))).toBe(false);
    expect(isEditableTarget(document.createElement("div"))).toBe(false);
    expect(isEditableTarget(document)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe("takesText", () => {
  const input = (type: string) => Object.assign(document.createElement("input"), { type });

  it.each(["text", "number", "search", "password", "email", "url", "date"])("claims an input of type %s", (type) => {
    expect(takesText(input(type))).toBe(true);
  });

  it.each(["range", "checkbox", "radio", "button", "color"])("leaves an input of type %s to the app", (type) => {
    expect(takesText(input(type))).toBe(false);
  });

  it("claims a textarea and a select, whose letters pick an option", () => {
    expect(takesText(document.createElement("textarea"))).toBe(true);
    expect(takesText(document.createElement("select"))).toBe(true);
  });
});
