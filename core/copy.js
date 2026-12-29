(() => {
  'use strict';
  // Preserve native selection and copy only for a user selection, never read the clipboard.
  function selected() {
    const el = document.activeElement;
    if (el?.matches('input,textarea')) return el.type!=='password' && el.selectionEnd>el.selectionStart;
    return !window.getSelection()?.isCollapsed;
  }
  window.addEventListener('keydown',e=>{
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code==='KeyC' && selected())
      e.stopImmediatePropagation();
  },true);
  window.addEventListener('copy',e=>{if(selected())e.stopImmediatePropagation();},true);
  window.addEventListener('selectstart',e=>{
    if ((e.target.parentElement || e.target).closest?.('div,p,td,th,span,code,pre,input,textarea,#da-unified-panel') &&
        !e.target.closest?.('button,[role=slider],#da-drag-handle')) e.stopImmediatePropagation();
  },true);

})();
