/**
 * PitWall Tempo — Dependency-Free Micro-Interactions (transform/opacity only)
 */

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/* 1. Tab Pill Glide */
let _lastPillRect = null;
export function glideTabPill(tablistEl, activeTabEl, { animate = true } = {}) {
  if (!tablistEl || !activeTabEl) return;
  const pill = tablistEl.querySelector('.view-tab-pill');
  if (!pill) return;

  const listRect = tablistEl.getBoundingClientRect();
  const tabRect = activeTabEl.getBoundingClientRect();
  if (listRect.width < 1 || tabRect.width < 1) return;

  const baseW = 100;
  const targetLeft = tabRect.left - listRect.left - 3;
  const targetScale = tabRect.width / baseW;
  const targetTransform = `translateX(${targetLeft.toFixed(2)}px) scaleX(${targetScale.toFixed(4)})`;

  if (!animate || !_lastPillRect || prefersReducedMotion() || typeof pill.animate !== 'function') {
    pill.style.transform = targetTransform;
    pill.style.opacity = '1';
    _lastPillRect = { left: targetLeft, width: tabRect.width };
    return;
  }

  const prevLeft = _lastPillRect.left;
  const prevWidth = _lastPillRect.width;
  const prevScale = prevWidth / baseW;
  const movingRight = targetLeft >= prevLeft;

  // Front edge leads, back edge catches up (transform-only)
  const midLeft = movingRight
    ? prevLeft + (targetLeft - prevLeft) * 0.25
    : targetLeft;
  const prevRight = prevLeft + prevWidth;
  const targetRight = targetLeft + tabRect.width;
  const midRight = movingRight
    ? targetRight
    : prevRight - (prevRight - targetRight) * 0.25;
  const midScale = Math.max(0.2, (midRight - midLeft) / baseW);

  pill.getAnimations?.().forEach((a) => a.cancel());
  pill.style.opacity = '1';
  pill.style.transform = targetTransform;
  pill.animate(
    [
      { transform: `translateX(${prevLeft.toFixed(2)}px) scaleX(${prevScale.toFixed(4)})` },
      { transform: `translateX(${midLeft.toFixed(2)}px) scaleX(${midScale.toFixed(4)})`, offset: 0.42 },
      { transform: targetTransform },
    ],
    { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }
  );

  _lastPillRect = { left: targetLeft, width: tabRect.width };
}

/* 2. Skeleton Handoff */
export function setSkeletonLoading(targets = [], loading = false) {
  const reduced = prefersReducedMotion();
  for (const el of targets) {
    if (!el) continue;
    if (loading) {
      el.classList.remove('is-revealed');
      el.classList.add('is-skeleton-loading');
      el.setAttribute('aria-busy', 'true');
    } else {
      const wasLoading = el.classList.contains('is-skeleton-loading');
      el.classList.remove('is-skeleton-loading');
      el.removeAttribute('aria-busy');
      if (wasLoading && !reduced) {
        el.classList.remove('is-revealed');
        void el.offsetWidth;
        el.classList.add('is-revealed');
      }
    }
  }
}

/* 3. Button-to-Progress */
export function setButtonProgress(btn, loading, loadingLabel = 'Loading…') {
  if (!btn) return;
  if (!btn.dataset.defaultHtml) {
    btn.dataset.defaultHtml = btn.innerHTML;
    btn.dataset.defaultAriaLabel = btn.getAttribute('aria-label') || btn.textContent.trim();
  }
  if (loading) {
    btn.classList.add('is-btn-loading');
    btn.setAttribute('aria-busy', 'true');
    btn.setAttribute('aria-label', loadingLabel);
    const labelSpan = btn.querySelector('.btn-label-text');
    if (labelSpan) labelSpan.textContent = loadingLabel;
  } else {
    btn.classList.remove('is-btn-loading');
    btn.removeAttribute('aria-busy');
    if (btn.dataset.defaultAriaLabel) {
      btn.setAttribute('aria-label', btn.dataset.defaultAriaLabel);
    }
    if (btn.dataset.defaultHtml) {
      btn.innerHTML = btn.dataset.defaultHtml;
    }
  }
}

/* 4. Origin-Aware Menus */
export function bindOriginMenu({ trigger, menu, container, origin = 'top left', onToggle } = {}) {
  if (!trigger || !menu) return;
  menu.style.transformOrigin = origin;
  menu.classList.add('origin-menu-panel');

  const close = ({ restoreFocus = false } = {}) => {
    const wasOpen = container ? container.classList.contains('is-open') : !menu.classList.contains('hidden');
    if (!wasOpen) return;
    if (container) container.classList.remove('is-open');
    else menu.classList.add('hidden');
    trigger.setAttribute('aria-expanded', 'false');
    onToggle?.(false);
    if (restoreFocus) trigger.focus();
  };

  const open = () => {
    if (container) container.classList.add('is-open');
    else menu.classList.remove('hidden');
    trigger.setAttribute('aria-expanded', 'true');
    onToggle?.(true);
  };

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = container ? container.classList.contains('is-open') : !menu.classList.contains('hidden');
    if (isOpen) close();
    else open();
  });

  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target) && !trigger.contains(e.target)) close();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close({ restoreFocus: true });
  });

  return { open, close };
}

export function enhanceSelectWithOriginMenu(selectEl) {
  if (!selectEl || selectEl.dataset.originEnhanced === '1') return null;
  selectEl.dataset.originEnhanced = '1';

  const wrap = document.createElement('div');
  wrap.className = 'origin-select-wrap';
  selectEl.parentNode.insertBefore(wrap, selectEl);
  wrap.appendChild(selectEl);
  selectEl.classList.add('sr-only-select');
  selectEl.tabIndex = -1;
  selectEl.setAttribute('aria-hidden', 'true');

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'control-select origin-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.id = `${selectEl.id}-trigger`;

  const labelEl = document.querySelector(`label[for="${selectEl.id}"]`);
  if (labelEl) labelEl.setAttribute('for', trigger.id);

  const labelSpan = document.createElement('span');
  labelSpan.className = 'origin-select-label';
  const chev = document.createElement('span');
  chev.className = 'origin-select-chev';
  chev.setAttribute('aria-hidden', 'true');
  chev.textContent = '▾';
  trigger.append(labelSpan, chev);

  const menu = document.createElement('div');
  menu.className = 'origin-menu-panel origin-select-menu hidden';
  menu.setAttribute('role', 'listbox');
  menu.style.transformOrigin = 'top left';

  wrap.append(trigger, menu);

  const syncFromSelect = () => {
    const opts = Array.from(selectEl.options);
    const active = opts.find((o) => o.selected) || opts[0];
    labelSpan.textContent = active ? active.textContent : 'Select…';
    menu.innerHTML = '';
    opts.forEach((opt) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `origin-select-option ${opt.selected ? 'is-selected' : ''}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', opt.selected ? 'true' : 'false');
      item.dataset.value = opt.value;
      item.textContent = opt.textContent;
      item.addEventListener('click', () => {
        if (selectEl.value !== opt.value) {
          selectEl.value = opt.value;
          selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        syncFromSelect();
        closeMenu({ restoreFocus: true });
      });
      menu.appendChild(item);
    });
  };

  const closeMenu = ({ restoreFocus = false } = {}) => {
    if (menu.classList.contains('hidden')) return;
    menu.classList.add('hidden');
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  };

  const openMenu = () => {
    // Close other open origin select menus first
    document.querySelectorAll('.origin-select-menu:not(.hidden)').forEach((m) => {
      if (m !== menu) {
        m.classList.add('hidden');
        m.previousElementSibling?.setAttribute('aria-expanded', 'false');
      }
    });
    syncFromSelect();
    menu.classList.remove('hidden');
    trigger.setAttribute('aria-expanded', 'true');
    const selectedBtn = menu.querySelector('.origin-select-option.is-selected') || menu.querySelector('.origin-select-option');
    selectedBtn?.focus();
  };

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu.classList.contains('hidden')) openMenu();
    else closeMenu();
  });

  menu.addEventListener('keydown', (e) => {
    const items = Array.from(menu.querySelectorAll('.origin-select-option'));
    const idx = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[Math.min(items.length - 1, idx + 1)]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[Math.max(0, idx - 1)]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu({ restoreFocus: true });
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
      e.preventDefault();
      closeMenu({ restoreFocus: true });
    }
  });

  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) closeMenu();
  });

  const observer = new MutationObserver(() => syncFromSelect());
  observer.observe(selectEl, { childList: true, subtree: true, attributes: true });
  selectEl.addEventListener('change', syncFromSelect);
  syncFromSelect();

  return { syncFromSelect, closeMenu };
}

/* 5. Hold-to-Confirm Clear */
export function bindHoldToConfirm(btn, { durationMs = 650, onConfirm, onShortPress } = {}) {
  if (!btn) return;
  btn.classList.add('hold-confirm-btn');
  const labelText = btn.textContent.trim() || 'Clear';
  btn.setAttribute('aria-label', `${labelText} (press and hold to confirm)`);
  btn.title = `Press and hold (${Math.round(durationMs / 100) / 10}s) to ${labelText.toLowerCase()}`;

  const fill = document.createElement('span');
  fill.className = 'hold-confirm-fill';
  fill.setAttribute('aria-hidden', 'true');
  const txt = document.createElement('span');
  txt.className = 'hold-confirm-label';
  txt.textContent = labelText;
  btn.textContent = '';
  btn.append(fill, txt);

  let timer = null;
  let holding = false;
  let completed = false;
  let startTs = 0;

  const cancel = () => {
    if (!holding) return;
    holding = false;
    window.clearTimeout(timer);
    timer = null;
    btn.classList.remove('is-holding');
    fill.style.transitionDuration = prefersReducedMotion() ? '0ms' : '150ms';
    fill.style.transform = 'scaleX(0)';
    txt.textContent = labelText;
    if (!completed && performance.now() - startTs < 240) {
      onShortPress?.();
    }
  };

  const start = () => {
    if (holding || btn.disabled) return;
    holding = true;
    completed = false;
    startTs = performance.now();
    btn.classList.add('is-holding');
    txt.textContent = 'Hold…';
    fill.style.transitionDuration = prefersReducedMotion() ? '0ms' : `${durationMs}ms`;
    void fill.offsetWidth;
    fill.style.transform = 'scaleX(1)';
    timer = window.setTimeout(() => {
      completed = true;
      holding = false;
      btn.classList.remove('is-holding');
      fill.style.transitionDuration = '0ms';
      fill.style.transform = 'scaleX(0)';
      txt.textContent = labelText;
      onConfirm?.();
    }, durationMs);
  };

  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    start();
  });
  btn.addEventListener('pointerup', cancel);
  btn.addEventListener('pointerleave', cancel);
  btn.addEventListener('pointercancel', cancel);
  btn.addEventListener('blur', cancel);

  btn.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      start();
    }
  });
  btn.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      cancel();
    }
  });
}

/* 6. Number Odometer */
export function odometerUpdate(el, nextText, { animate = true } = {}) {
  if (!el) return;
  const text = String(nextText ?? '');
  const prev = el.dataset.odoValue;
  el.classList.add('odo-value');
  el.setAttribute('aria-label', text);

  if (prev === text) return;
  el.dataset.odoValue = text;

  if (!animate || prev === undefined || prefersReducedMotion()) {
    el.textContent = text;
    return;
  }

  // Build spans for digits that changed; screen readers read aria-label
  el.textContent = '';
  const frag = document.createDocumentFragment();
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const isDigit = ch >= '0' && ch <= '9';
    const changed = prev[i] !== ch;
    if (isDigit && changed) {
      const slot = document.createElement('span');
      slot.className = 'odo-digit-slot';
      slot.setAttribute('aria-hidden', 'true');
      const inner = document.createElement('span');
      inner.className = 'odo-digit-roll';
      inner.textContent = ch;
      slot.appendChild(inner);
      frag.appendChild(slot);
    } else {
      const span = document.createElement('span');
      span.setAttribute('aria-hidden', 'true');
      span.textContent = ch;
      frag.appendChild(span);
    }
  }
  el.appendChild(frag);
}

/* 7. Checkmark Draw */
export function renderStatusWithCheck(statusEl, text, { showCheck = false, isLoading = false } = {}) {
  if (!statusEl) return;
  statusEl.classList.toggle('is-loading', Boolean(isLoading));
  statusEl.classList.toggle('is-ready-check', Boolean(showCheck && !isLoading));

  if (showCheck && !isLoading) {
    statusEl.innerHTML =
      `<svg class="status-check-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
      `<circle class="status-check-circle" cx="8" cy="8" r="6.5" stroke="currentColor" stroke-width="1.5"/>` +
      `<path class="status-check-tick" d="M4.6 8.3l2.3 2.3 4.5-4.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>` +
      `</svg><span>${text}</span>`;
  } else {
    statusEl.textContent = text;
  }
}

/* 8. Delete Collapse (FLIP transform-only) */
export function collapseAndUpdateList(containerEl, updateDomFn) {
  if (!containerEl) {
    updateDomFn();
    return;
  }
  if (prefersReducedMotion()) {
    updateDomFn();
    return;
  }

  const prevChildren = Array.from(containerEl.children);
  const firstRects = new Map();
  for (const child of prevChildren) {
    const key = child.dataset?.lapId || child.textContent?.slice(0, 24);
    if (key) firstRects.set(key, child.getBoundingClientRect());
  }

  updateDomFn();

  const nextChildren = Array.from(containerEl.children);
  for (const child of nextChildren) {
    const key = child.dataset?.lapId || child.textContent?.slice(0, 24);
    const first = key ? firstRects.get(key) : null;
    if (!first) continue;
    const last = child.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && typeof child.animate === 'function') {
      child.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)` },
          { transform: 'translate(0, 0)' },
        ],
        { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }
  }
}
