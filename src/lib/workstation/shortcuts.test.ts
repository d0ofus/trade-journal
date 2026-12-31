import test from "node:test";
import assert from "node:assert/strict";
import { bindingConflict, commandShortcuts, defaultShortcuts, keyBinding, matchCommand, matchMouseCommand, mouseBinding, restoreShortcuts } from "./shortcuts";

const key = (value: string, modifiers = {}) => ({ key: value, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...modifiers });
test("mouse bindings coexist with keyboard preferences and match exact modifiers", () => {
  const click = { ...key("", { shiftKey: true }), button: 0 };
  const prefs = defaultShortcuts();
  assert.equal(commandShortcuts("tool.measure", prefs), "M or Shift + Left Click");
  assert.equal(matchMouseCommand(click, prefs)?.tool, "measure");
  assert.equal(matchCommand(key("m"), prefs, "chart")?.tool, "measure");
  assert.equal(matchMouseCommand({ ...click, altKey: true }, prefs), undefined);
  assert.equal(mouseBinding({ ...click, button: 1, ctrlKey: true }), "Mod+Shift+MouseMiddle");
  assert.equal(mouseBinding({ ...click, button: 2, metaKey: true, altKey: true }), "Mod+Alt+Shift+MouseRight");
  assert.equal(mouseBinding({ ...click, button: 3 }), null);
  assert.match(bindingConflict("tool.ray", "Shift+MouseLeft", prefs, "mouseBindings")!, /Already assigned/);
  assert.match(bindingConflict("tool.ray", "MouseLeft", prefs, "mouseBindings")!, /reserved/);
  prefs.singleKeys = false;
  assert.equal(matchMouseCommand(click, prefs)?.tool, "measure");
  prefs.enabled = false;
  assert.equal(matchMouseCommand(click, prefs), undefined);
});
test("legacy preferences gain mouse defaults while explicit clears and reassigned clicks survive restore", () => {
  const legacy = restoreShortcuts({ version: 1, bindings: { "tool.measure": "Y" } });
  assert.equal(commandShortcuts("tool.measure", legacy), "Y or Shift + Left Click");
  const custom = restoreShortcuts({ version: 1, mouseBindings: {
    "chart.fit": "Shift+MouseLeft", "chart.date": "MouseMiddle", "panel.journal": "MouseRight",
    "trade.next": "MouseRight", "tool.ray": "MouseLeft", "tool.text": "Shift+M",
  } });
  assert.equal(custom.mouseBindings["tool.measure"], null);
  assert.equal(custom.mouseBindings["chart.fit"], "Shift+MouseLeft");
  assert.equal(custom.mouseBindings["chart.date"], "MouseMiddle");
  assert.equal(custom.mouseBindings["panel.journal"], "MouseRight");
  for (const id of ["trade.next", "tool.ray", "tool.text"]) assert.equal(custom.mouseBindings[id], null);
  custom.mouseBindings["chart.fit"] = null;
  assert.deepEqual(restoreShortcuts(custom), custom);
});
test("Journal toggle is available across the workstation and preserves custom assignments", () => {
  const event = key("J", { shiftKey: true });
  for (const scope of ["chart", "workstation"] as const) assert.equal(matchCommand(event, defaultShortcuts(), scope)?.id, "panel.journal");
  const saved = restoreShortcuts({ version: 1, bindings: { "trade.next": "Shift+J" } });
  assert.equal(saved.bindings["trade.next"], "Shift+J"); assert.equal(saved.bindings["panel.journal"], null);
  assert.equal(restoreShortcuts({ version: 1, bindings: { "panel.journal": null } }).bindings["panel.journal"], null);
  assert.equal(restoreShortcuts({ version: 1, bindings: { "panel.journal": "Shift+Y" } }).bindings["panel.journal"], "Shift+Y");
  assert.equal(matchCommand(event, { ...defaultShortcuts(), singleKeys: false }, "chart"), undefined);
});
test("execution labels have a configurable chart-only shortcut without taking saved keys", () => {
  assert.equal(matchCommand(key("L", { shiftKey: true }), defaultShortcuts(), "chart")?.id, "chart.labels");
  assert.equal(matchCommand(key("L", { shiftKey: true }), defaultShortcuts(), "workstation"), undefined);
  const saved = restoreShortcuts({ version: 1, bindings: { "tool.arrow": "Shift+L" } });
  assert.equal(saved.bindings["tool.arrow"], "Shift+L");
  assert.equal(saved.bindings["chart.labels"], null);
  assert.equal(restoreShortcuts({ version: 1, bindings: { "chart.labels": null } }).bindings["chart.labels"], null);
});
test("comparison toggle is chart-scoped and its new default preserves saved assignments", () => {
  const event = key("I", { shiftKey: true });
  assert.equal(matchCommand(event, defaultShortcuts(), "chart")?.id, "chart.comparison");
  assert.equal(matchCommand(event, defaultShortcuts(), "workstation"), undefined);
  const saved = restoreShortcuts({ version: 1, bindings: { "tool.ray": "Shift+I" } });
  assert.equal(saved.bindings["tool.ray"], "Shift+I");
  assert.equal(saved.bindings["chart.comparison"], null);
  assert.equal(restoreShortcuts({ version: 1, bindings: { "chart.comparison": null } }).bindings["chart.comparison"], null);
});
test("chart shortcuts are focused, remappable, disableable and respect modifiers", () => {
  const prefs = defaultShortcuts();
  assert.equal(matchCommand(key("r"), prefs, "chart")?.tool, "ray");
  assert.equal(matchCommand(key("r"), prefs, "workstation"), undefined);
  assert.equal(matchCommand(key("F", { shiftKey: true }), prefs, "chart")?.id, "workspace.focus");
  prefs.bindings["tool.ray"] = "Shift+Y";
  assert.equal(matchCommand(key("r"), prefs, "chart"), undefined);
  assert.equal(matchCommand(key("Y", { shiftKey: true }), prefs, "chart")?.tool, "ray");
  prefs.singleKeys = false;
  assert.equal(matchCommand(key("Y", { shiftKey: true }), prefs, "chart"), undefined);
  assert.equal(matchCommand(key("z", { metaKey: true }), prefs, "chart")?.id, "drawing.undo");
  prefs.enabled = false;
  assert.equal(matchCommand(key("z", { ctrlKey: true }), prefs, "chart"), undefined);
});
test("conflicts, reserved browser keys and corrupt saved preferences are handled", () => {
  assert.match(bindingConflict("tool.ray", "H", defaultShortcuts())!, /Already assigned/);
  assert.match(bindingConflict("tool.ray", "Mod+R", defaultShortcuts())!, /reserved/);
  assert.match(bindingConflict("tool.ray", "Escape", defaultShortcuts())!, /normal behavior/);
  assert.equal(bindingConflict("tool.ray", "Shift+Y", defaultShortcuts()), null);
  const restored = restoreShortcuts({ version: 1, bindings: { "tool.ray": "H", "chart.date": "Mod+R", "tool.text": null } });
  assert.equal(restored.bindings["tool.ray"], null);
  assert.equal(restored.bindings["chart.date"], null);
  assert.equal(restored.bindings["tool.text"], null);
  assert.deepEqual(restoreShortcuts({ version: 99 }), defaultShortcuts());
  assert.equal(keyBinding(key("?", { shiftKey: true })), "?");
  assert.equal(keyBinding(key("Dead", { isComposing: true })), null);
});

test("Alt+R resets only a focused chart's price scale and respects saved shortcuts", () => {
  const id = "chart.resetPriceScale", event = key("r", { altKey: true });
  const prefs = restoreShortcuts({ version: 1, singleKeys: false, bindings: { "chart.fit": "Shift+T" } });
  assert.equal(matchCommand(event, prefs, "chart")?.id, id);
  assert.equal(matchCommand(event, prefs, "workstation"), undefined);
  assert.equal(matchCommand(event, { ...prefs, enabled: false }, "chart"), undefined);
  assert.match(bindingConflict("tool.ray", "Alt+R", prefs)!, /Reset price scale/);
  const saved = restoreShortcuts({ version: 1, bindings: { "trade.next": "Alt+R" } });
  assert.equal(saved.bindings[id], null);
  assert.equal(saved.bindings["trade.next"], "Alt+R");
  assert.equal(restoreShortcuts({ version: 1, bindings: { [id]: null } }).bindings[id], null);
  assert.equal(matchCommand(key("r"), defaultShortcuts(), "chart")?.tool, "ray");
  assert.equal(matchCommand(key("T", { shiftKey: true }), defaultShortcuts(), "chart")?.id, "chart.fit");
});

test("new chart actions have scoped defaults and preserve existing customized keys", () => {
  const prefs = defaultShortcuts();
  for (const [letter, id] of [["B", "chart.beforeTrade"], ["T", "chart.fit"], ["E", "chart.session"]]) {
    assert.equal(matchCommand(key(letter, { shiftKey: true }), prefs, "chart")?.id, id);
    assert.equal(matchCommand(key(letter, { shiftKey: true }), prefs, "workstation"), undefined);
    const saved = restoreShortcuts({ version: 1, bindings: { "trade.next": `Shift+${letter}` } });
    assert.equal(saved.bindings["trade.next"], `Shift+${letter}`);
    assert.equal(saved.bindings[id], null);
  }
  assert.equal(restoreShortcuts({ version: 1, bindings: { "chart.session": null } }).bindings["chart.session"], null);
  assert.equal(restoreShortcuts({ version: 1, bindings: { "chart.session": "Shift+B" } }).bindings["chart.beforeTrade"], null);
});
