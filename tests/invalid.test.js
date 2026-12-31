const test = require('node:test');
const assert = require('node:assert/strict');
const {detect, confirmInvalid} = require('../core/invalid');

const map = detect('highway',{map:0});
test('Invalid reasons follow road type and existing warning priority', () => {
  assert.equal(map.phrase,'Map speed limit problem');
  assert.equal(detect('urban',{navigationKnown:true,navigationLost:true}).phrase,'No navigation');
  assert.equal(detect('highway',{autoDrive:true,map:0},true).phrase,'Autonomous driving data');
  assert.equal(detect('urban',{navigationKnown:true,map:0}),null);
  assert.equal(detect('urban',{}),null);
  assert.equal(detect('highway',{map:null,navigationLost:true}),null);
  assert.equal(detect('highway',{map:0},true),null);
});

function fixture() {
  let open = false;
  const actions = [];
  class Element {
    constructor(textContent, click) { Object.assign(this,{textContent,click}); }
    getClientRects() { return [1]; }
    closest() { return null; }
    matches() { return false; }
    getAttribute() { return null; }
    dispatchEvent(event) { actions.push([event.type,this.value]); }
    get value() { return this.content || ''; }
    set value(v) { this.content = v; }
  }
  const toggle = new Element('Toàn bộ hợp lệ',() => { actions.push('toggle'); open = true; });
  const dialog = new Element('Lý do không hợp lệ');
  const input = new Element('');
  const select = new Element('');
  const other = new Element('Khác');
  other.value = 'other';
  select.options = [other];
  Object.defineProperty(select,'selectedOptions',{get:() => select.value === 'other' ? [other] : []});
  const save = new Element('Lưu',() => { actions.push('save'); open = false; });
  dialog.querySelector = () => select;
  dialog.querySelectorAll = s => s.startsWith('select') ? [select] : s === 'textarea' ? [input] : [save];
  const doc = {querySelectorAll:s => {
    if (s.includes('switch')) return [toggle];
    if (s.includes('dialog')) return open ? [dialog] : [];
    throw Error('Unexpected document-wide lookup: ' + s);
  }};
  return {doc, actions, input, select, other};
}
test('Only save the invalid reason in the dialog after selecting Other and filling the phrase', async () => {
  for (const reason of [map, detect('urban',{navigationKnown:true,navigationLost:true}), detect('urban',{autoDrive:true})]) {
    const {doc, actions} = fixture();
    await confirmInvalid(doc,reason,() => true);
    assert.deepEqual(actions,['toggle',['change','other'],['input',reason.phrase],['change',reason.phrase],'save']);
  }
});
test('Select Khác in a newly opened dropdown outside the modal', async t => {
  const {doc, actions, select, other} = fixture();
  const original = globalThis.MouseEvent;
  globalThis.MouseEvent = Event;
  t.after(() => {
    if (original) globalThis.MouseEvent = original;
    else delete globalThis.MouseEvent;
  });
  delete select.options;
  let expanded = false;
  select.querySelector = () => null;
  select.querySelectorAll = () => [];
  select.click = () => { expanded = true; };
  other.click = () => { select.textContent = other.textContent; actions.push('Khác'); };
  const lookup = doc.querySelectorAll;
  doc.querySelectorAll = s => s.includes('option') ? (expanded ? [other] : []) : lookup(s);
  const reason = detect('urban',{navigationKnown:true,navigationLost:true});
  await confirmInvalid(doc,reason,() => true);
  assert.deepEqual(actions,['toggle',['mousedown',''],'Khác',['input','No navigation'],['change','No navigation'],'save']);
});
test('Do not overwrite another reason or save on a changed task', async () => {
  const f = fixture();
  f.input.value = 'existing';
  await assert.rejects(confirmInvalid(f.doc,map,() => true),/nội dung khác/);
  assert.equal(f.input.value,'existing');
  assert.ok(!f.actions.includes('save'));
  const g = fixture();
  await assert.rejects(confirmInvalid(g.doc,map,() => !g.input.value),/thay đổi/);
  assert.ok(!g.actions.includes('save'));
});
