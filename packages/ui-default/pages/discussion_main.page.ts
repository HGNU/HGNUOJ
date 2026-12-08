import { NamedPage } from 'vj/misc/Page';

export default new NamedPage('discussion_main', () => {
  const form = document.querySelector<HTMLFormElement>('[data-announcement-order-form]');
  if (!form) return;
  const list = form.querySelector<HTMLOListElement>('[data-announcement-order]');
  const order = form.querySelector<HTMLInputElement>('input[name="order"]');
  const save = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  const feedback = form.querySelector<HTMLElement>('[data-announcement-order-feedback]');
  const defaultCategory = form.querySelector<HTMLSelectElement>('[name="defaultCategory"]');
  const initialDefault = defaultCategory?.value;
  const rows = () => [...list.querySelectorAll<HTMLElement>('[data-announcement-id]')];
  const serialize = () => rows().map((row) => row.dataset.announcementId).join(',');
  const initial = serialize();
  order.value = initial;

  function updateSave() {
    order.value = serialize();
    save.disabled = order.value === initial && defaultCategory?.value === initialDefault;
  }
  defaultCategory?.addEventListener('change', updateSave);

  function update(row: HTMLElement) {
    updateSave();
    const current = rows();
    for (const [index, item] of current.entries()) {
      item.querySelector<HTMLButtonElement>('[data-announcement-move="up"]').disabled = index === 0;
      item.querySelector<HTMLButtonElement>('[data-announcement-move="down"]').disabled = index === current.length - 1;
    }
    const title = row.querySelector('[data-announcement-title]').textContent;
    feedback.textContent = `${title} 已移到第 ${current.indexOf(row) + 1} 位`;
  }

  list.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-announcement-move]');
    if (!button) return;
    const row = button.closest<HTMLElement>('[data-announcement-id]');
    const up = button.dataset.announcementMove === 'up';
    const target = up ? row.previousElementSibling : row.nextElementSibling;
    if (!target) return;
    list.insertBefore(row, up ? target : target.nextElementSibling);
    update(row);
    (button.disabled ? row.querySelector<HTMLButtonElement>('[data-announcement-move]:enabled') : button)?.focus();
  });

  let dragged: HTMLElement;
  let indicator: HTMLElement;
  function clearIndicator() {
    indicator?.classList.remove('is-drop-before', 'is-drop-after');
    indicator = undefined;
  }

  list.addEventListener('dragstart', (event) => {
    const handle = (event.target as HTMLElement).closest('[data-announcement-handle]');
    if (!handle) {
      event.preventDefault();
      return;
    }
    dragged = handle.closest('[data-announcement-id]');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragged.dataset.announcementId);
    dragged.classList.add('is-dragging');
  });

  function dropTarget(event: DragEvent) {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-announcement-id]');
    if (!row || row === dragged) return null;
    const box = row.getBoundingClientRect();
    return { row, after: event.clientY >= box.top + box.height / 2 };
  }

  list.addEventListener('dragover', (event) => {
    if (!dragged) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const target = dropTarget(event);
    clearIndicator();
    if (target) {
      indicator = target.row;
      indicator.classList.add(target.after ? 'is-drop-after' : 'is-drop-before');
    }
  });
  list.addEventListener('dragleave', (event) => {
    if (!list.contains(event.relatedTarget as Node)) clearIndicator();
  });
  list.addEventListener('drop', (event) => {
    if (!dragged) return;
    event.preventDefault();
    const target = dropTarget(event);
    if (target) {
      list.insertBefore(dragged, target.after ? target.row.nextElementSibling : target.row);
      update(dragged);
    }
    clearIndicator();
  });
  list.addEventListener('dragend', () => {
    dragged?.classList.remove('is-dragging');
    dragged = undefined;
    clearIndicator();
  });
});
