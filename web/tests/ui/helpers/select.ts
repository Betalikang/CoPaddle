import { act, fireEvent, screen } from '@testing-library/react';

/**
 * 在 happy-dom 里操作 Radix Select。
 *
 * Select 依赖指针捕获与滚动，测试环境没有，先补上；
 * 再按真实的指针事件序列选择：在触发器上按下 → 在选项上抬起。
 */

/** 只打开下拉、不选：用来断言「选项里有没有某一项」。 */
export async function openSelect(trigger: HTMLElement) {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};

  trigger.focus();
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  });
}

export async function pickOption(trigger: HTMLElement, optionName: string) {
  await openSelect(trigger);
  const option = await screen.findByRole('option', { name: optionName }, { timeout: 5000 });
  await act(async () => {
    fireEvent.pointerUp(option, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(option);
  });
}
