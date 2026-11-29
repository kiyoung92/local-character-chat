// jsdom은 HTMLDialogElement.showModal/close를 구현하지 않는다. 브라우저의 핵심 동작만 흉내 낸다:
// showModal은 open 속성을 켜고, close는 open 속성을 끄고 close 이벤트를 보낸다 (이미 닫혀 있으면 아무것도 하지 않는다).
// 포커스 트랩, ::backdrop, Esc(cancel) 처리는 흉내 내지 않는다 (cancel은 테스트가 직접 일으킨다).
// 이미 구현되어 있으면 건드리지 않는다.
export function installDialogPolyfill(): void {
  const prototype = HTMLDialogElement.prototype;

  if (typeof prototype.showModal !== 'function') {
    prototype.showModal = function showModal(this: HTMLDialogElement): void {
      if (this.hasAttribute('open')) {
        throw new DOMException('The dialog is already open', 'InvalidStateError');
      }
      this.setAttribute('open', '');
    };
  }

  if (typeof prototype.close !== 'function') {
    prototype.close = function close(this: HTMLDialogElement): void {
      if (!this.hasAttribute('open')) {
        return;
      }
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  }
}
