(() => {
  'use strict';
  const DEFAULT_SHORTCUT = Object.freeze({
    altKey: false, ctrlKey: false, shiftKey: false, metaKey: false,
    code: 'KeyH', label: 'H'
  });

  function ignoreShortcut(e) {
    if (e.repeat || e.isComposing || e.keyCode === 229) return true;
    const editable = node => node?.isContentEditable ||
      node?.matches?.('input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"], [role="spinbutton"]');
    return (e.composedPath?.() || [e.target]).some(editable) ||
      !!editable(globalThis.document?.activeElement);
  }

  function matchesShortcut(e, shortcut) {
    return !!e && !!shortcut && e.code === shortcut.code &&
      ['altKey','ctrlKey','shiftKey','metaKey'].every(key => !!e[key] === !!shortcut[key]) &&
      !ignoreShortcut(e);
  }

  const api = { DEFAULT_SHORTCUT, ignoreShortcut, matchesShortcut };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.__daShortcut = api;
})();
