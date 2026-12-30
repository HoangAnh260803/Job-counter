(() => {
  const reasons = {
    auto: {label:'Auto Drive', phrase:'Autonomous driving data'},
    map: {label:'Map Limit = 0 (cao tốc)', phrase:'Map speed limit problem'},
    nav: {label:'Mất điều hướng', phrase:'No navigation'}
  };
  function detect(road, metrics, driftPending) {
    if (metrics.autoDrive) return reasons.auto;
    if (driftPending) return null;
    if (road === 'highway' && metrics.map === 0) return reasons.map;
    const hasData = [metrics.speed, metrics.map, metrics.accel].some(v => v != null);
    if (road === 'urban' && (metrics.navigationKnown ? metrics.navigationLost : hasData)) return reasons.nav;
    return null;
  }

  const text = el => (el.innerText || el.textContent || '').trim().replace(/\s+/g,' ');
  const visible = (root, selector) => [...root.querySelectorAll(selector)].filter(el =>
    el.getClientRects().length && !el.closest('[aria-hidden="true"],#da-unified-panel'));
  const only = items => items.length === 1 ? items[0] : null;
  const enabled = el => el && !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
    !el.matches('.is-disabled,.ant-btn-loading,.n-button--disabled,.ant-switch-disabled');

  async function confirmInvalid(doc, reason, current) {
    const guard = () => {
      if (!current()) throw Error('Trang hoặc lỗi đã thay đổi. Hãy kiểm tra lại.');
    };
    async function wait(read, error) {
      for (let i = 0; i < 50; i++) {
        guard();
        const value = read();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve,60));
      }
      throw Error(error);
    }
    guard();
    const dialogs = () => visible(doc,'[role="dialog"],.ant-modal,.n-dialog,.n-card,.el-dialog')
      .filter(el => /Lý do không hợp lệ/i.test(text(el)));
    if (dialogs().length) throw Error('Hãy đóng hộp lý do đang mở trước khi xác nhận.');
    const toggle = only(visible(doc,'[role="switch"],.ant-switch,.n-switch,.el-switch')
      .filter(el => /^Toàn bộ hợp lệ$/i.test(text(el)) ||
        el.getAttribute('aria-label') === 'Toàn bộ hợp lệ' ||
        (el.getAttribute('aria-checked') === 'true' &&
          /Toàn bộ hợp lệ/i.test(text(el)))));
    if (!enabled(toggle) || toggle.getAttribute('aria-checked') === 'false')
      throw Error('Không tìm thấy công tắc “Toàn bộ hợp lệ” đang bật.');
    toggle.click();
    const dialog = await wait(() => dialogs().find(el => el.querySelector('select,.ant-select,.n-select,.el-select,[role="combobox"]')),
      'Không mở được hộp Lý do không hợp lệ.');
    const field = () => only(visible(dialog,'select,.ant-select,.n-select,.el-select')) ||
      only(visible(dialog,'[role="combobox"]'));
    const select = await wait(field,'Không tìm thấy ô chọn lý do.');
    const other = el => /^Khác$/i.test(text(el));
    const selected = () => {
      const el = field();
      return el && (el.options ? [...el.selectedOptions].some(other) :
        other(el) || el.value === 'Khác' || visible(el,'.ant-select-selection-item,.n-base-selection-label,.el-select__selected-item').some(other));
    };
    if (!selected()) {
      if (select.options) {
        const option = only([...select.options].filter(other));
        if (!enabled(option)) throw Error('Không có lựa chọn Khác.');
        select.value = option.value;
        select.dispatchEvent(new Event('change',{bubbles:true}));
      } else {
        const options = () => visible(doc,'.ant-select-item-option,.ant-select-dropdown-menu-item,.n-base-select-option,.el-select-dropdown__item,[role="option"]')
          .filter(other);
        const previous = new Set(options());
        const trigger = select.querySelector('.ant-select-selector,.n-base-selection,.el-select__wrapper') || select;
        trigger.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));
        trigger.click();
        const option = await wait(() => only(options().filter(el => !previous.has(el))), 'Không tìm thấy lựa chọn Khác.');
        option.click();
      }
    }
    const input = await wait(() => selected() && only(visible(dialog,'textarea')), 'Chưa chọn được Khác hoặc thiếu ô nhập lý do.');
    if (input.value && input.value !== reason.phrase) throw Error('Ô lý do đã có nội dung khác. Hãy kiểm tra lại.');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,reason.phrase);
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    await new Promise(resolve => setTimeout(resolve,100));
    const save = await wait(() => {
      const button = only(visible(dialog,'button,[role="button"]').filter(el => text(el) === 'Lưu'));
      return dialogs().includes(dialog) && selected() && input.value === reason.phrase &&
        only(visible(dialog,'textarea')) === input && enabled(button) && button;
    }, 'Chưa lưu được. Kiểm tra lý do và nút Lưu trong hộp thoại.');
    guard();
    save.click();
    await wait(() => !dialogs().length,'Đã nhấn Lưu nhưng hộp thoại vẫn mở. Hãy kiểm tra lại.');
  }
  const api = {detect, confirmInvalid};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.__daInvalid = api;
})();
