/* voice-transcribe-buttons.js — кнопка «расшифровать» у голосовых сообщений.
 *
 * Контекстное меню на пузырях не работает: WhatsApp Web гасит contextmenu
 * (preventDefault) и рисует своё HTML-меню, так что Electron-событие
 * `context-menu` до main-процесса не доходит. Поэтому триггер — небольшая
 * плашка-кнопка под пузырём (полупрозрачная, проявляется при наведении).
 *
 * Клик шлёт TRANSCRIBE_VOICE через токен-мост guest→host; остальной флоу
 * (захват аудио, whisper) ведёт main-процесс — см. src/voice-transcribe.js.
 */

function voiceTranscribeButtonsScript(token) {
  const tokenJs = JSON.stringify(typeof token === 'string' ? token : '');
  return `(() => {
    function waIsDark() {
      try {
        const probe = document.querySelector('#app') || document.body;
        const bg = getComputedStyle(probe).backgroundColor || '';
        const m = bg.match(/rgba?\\(([^)]+)\\)/);
        if (!m) return false;
        const [r, g, b] = m[1].split(',').map((v) => parseFloat(v));
        return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
      } catch { return false; }
    }

    if (window.__waDeckVoiceBtnBound) return true;
    window.__waDeckVoiceBtnBound = true;

    const __WADECK_TOKEN = ${tokenJs};
    const __waDeckEmit = (kind, json) => {
      const send = window.__waDeckGuestSend;
      if (typeof send === 'function') {
        try { send(__WADECK_TOKEN, kind, json); return; } catch (_) {}
      }
      console.log('__WADECK_' + kind + '__' + __WADECK_TOKEN + ':' + json);
    };

    /* Наведение — через инжектированный стиль (inline :hover не бывает) */
    if (!document.getElementById('__wadeck-voice-btn-style')) {
      const st = document.createElement('style');
      st.id = '__wadeck-voice-btn-style';
      st.textContent = [
        '.__wadeck-voice-btn{opacity:.35;transition:opacity .15s ease}',
        '[role="row"]:hover .__wadeck-voice-btn{opacity:1}',
      ].join('');
      (document.head || document.documentElement).appendChild(st);
    }

    /* Голосовое: ряд сообщений в панели чата (#main) с аудиоплеером.
       Видео: превью с play-оверлеем или уже загруженный <video>.
       Иконки: до декабря 2026 — span[data-icon="audio-play"|"ptt"|…], потом
       WhatsApp перешёл на <svg><title>ic-…</title> без data-icon (кнопка
       расшифровки пропала на всех ОС). Смотрим оба варианта. */
    const iconNames = (root) => Array.from(root.querySelectorAll('span[data-icon], svg > title'))
      .map((e) => String(e.getAttribute('data-icon') || e.textContent || '').toLowerCase());
    const hasIcon = (root, re) => iconNames(root).some((n) => re.test(n));
    const VOICE_RE = /audio-play|audio-pause|ptt|keyboard-voice|^ic-mic/;
    const VIDEO_RE = /media-play|video-pip|ptv|videocam|play-circle/;
    const rowKind = (row) => {
      if (row.querySelector('[data-testid="ptt_audio_body"], [data-testid*="audio"], audio')
        || hasIcon(row, VOICE_RE)) return 'voice';
      /* GIF WhatsApp — тоже <video>, но без звука: кнопка там бессмысленна */
      if (hasIcon(row, /gif/)) return '';
      const vid = row.querySelector('video');
      const vidIcon = hasIcon(row, VIDEO_RE);
      if (vid && vid.loop && !vidIcon) return '';
      if (vidIcon || vid) return 'video';
      return '';
    };

    function makeButton(row, kind) {
      const btn = document.createElement('div');
      btn.className = '__wadeck-voice-btn';
      /* Тонкая контурная иконка вместо эмодзи 🎤/🎬 — тот же вес, что у иконок
         оболочки. Через createElementNS: innerHTML в WhatsApp может упереться в
         Trusted Types. */
      const NS = 'http://www.w3.org/2000/svg';
      const ic = document.createElementNS(NS, 'svg');
      ic.setAttribute('viewBox', '0 0 24 24');
      ic.setAttribute('width', '12');
      ic.setAttribute('height', '12');
      ic.setAttribute('fill', 'none');
      ic.setAttribute('stroke', 'currentColor');
      ic.setAttribute('stroke-width', '2');
      ic.setAttribute('stroke-linecap', 'round');
      ic.setAttribute('stroke-linejoin', 'round');
      ic.setAttribute('aria-hidden', 'true');
      ic.style.cssText = 'flex:0 0 auto;display:block';
      const paths = kind === 'video'
        ? ['M15 10l5-3v10l-5-3', 'M3 7h12v10H3z']
        : ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M19 11a7 7 0 0 1-14 0', 'M12 18v3'];
      for (const d of paths) {
        const pth = document.createElementNS(NS, 'path');
        pth.setAttribute('d', d);
        ic.appendChild(pth);
      }
      const lbl = document.createElement('span');
      lbl.textContent = 'Расшифровать';
      btn.appendChild(ic);
      btn.appendChild(lbl);
      btn.style.cssText = [
        'margin:2px 8px 2px 48px',
        'padding:2px 9px',
        'width:fit-content',
        'display:flex',
        'align-items:center',
        'gap:5px',
        'font-size:11px',
        'line-height:1.5',
        'border-radius:999px',
        /* Та же логика темы, что у переводчика: тёмная пилюля на светлом WA
           выпадала из интерфейса. */
        'background:' + (waIsDark() ? 'rgba(31,44,51,0.9)' : 'rgba(255,255,255,0.95)'),
        'border:1px solid ' + (waIsDark() ? 'rgba(255,255,255,0.1)' : 'rgba(17,18,16,0.1)'),
        'color:' + (waIsDark() ? '#8696a0' : '#667781'),
        'cursor:pointer',
        'user-select:none',
        '-webkit-user-select:none',
      ].join(';');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        let id = row.getAttribute('data-wadeck-voice-id');
        if (!id) {
          id = 'v' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
          row.setAttribute('data-wadeck-voice-id', id);
        }
        btn.remove();
        __waDeckEmit('TRANSCRIBE_VOICE', JSON.stringify({ id: id, kind: kind }));
      });
      return btn;
    }

    function sweep() {
      const main = document.querySelector('#main');
      if (!main) return;
      /* Виртуализация чата переиспользует DOM-ряды: кнопка, оставшаяся в
         ряду без аудиоплеера, — мусор от прежнего сообщения. */
      const stale = main.querySelectorAll('.__wadeck-voice-btn');
      for (let i = 0; i < stale.length; i++) {
        const row = stale[i].closest('[role="row"]');
        if (!row || !rowKind(row)) stale[i].remove();
      }
      /* Виртуализация переиспользует ряды: id, оставшийся от прежнего
         сообщения, приклеивал бы транскрипт к чужому пузырю */
      const tagged = main.querySelectorAll('[data-wadeck-voice-id]');
      for (let i = 0; i < tagged.length; i++) {
        if (!rowKind(tagged[i]) && !tagged[i].querySelector('.__wadeck-voice-tr')) {
          tagged[i].removeAttribute('data-wadeck-voice-id');
        }
      }
      const rows = main.querySelectorAll('[role="row"]');
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const kind = rowKind(row);
        if (!kind) continue;
        if (row.querySelector(':scope .__wadeck-voice-btn')) continue;
        const box = row.querySelector(':scope .__wadeck-voice-tr');
        /* Плашка с готовым текстом или прогрессом — кнопка не нужна;
           после ошибки кнопку возвращаем (повторная попытка). */
        if (box && box.dataset.state !== 'error') continue;
        row.appendChild(makeButton(row, kind));
      }
    }

    let sweepTimer = null;
    const scheduleSweep = () => {
      /* Фоновые аккаунты не надо обходить: свип крутился во ВСЕХ webview,
         хотя кнопки нужны только в том, на который смотрит пользователь.
         Флаг ставит дека при переключении аккаунта (см. refreshWebviewVisibility). */
      if (window.__waDeckWebviewActive === false) return;
      if (sweepTimer) return;
      sweepTimer = setTimeout(() => { sweepTimer = null; try { sweep(); } catch (_) {} }, 400);
    };

    /* В фоновом аккаунте observer на всё body с subtree порождал MutationRecord
       на каждую мутацию WhatsApp (давление на GC), хотя колбэк сразу выходил.
       Отключаем его при неактивности и включаем обратно при активации: флаг
       дека пишет присваиванием window.__waDeckWebviewActive (pushActiveFlag),
       поэтому перехватываем запись аксессором. */
    const observer = new MutationObserver(scheduleSweep);
    let observing = false;
    const syncObserver = () => {
      const want = window.__waDeckWebviewActive !== false;
      if (want && !observing) {
        observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
        observing = true;
        scheduleSweep();
      } else if (!want && observing) {
        observer.disconnect();
        observing = false;
        if (sweepTimer) { clearTimeout(sweepTimer); sweepTimer = null; }
      }
    };
    try {
      let activeFlag = window.__waDeckWebviewActive;
      Object.defineProperty(window, '__waDeckWebviewActive', {
        configurable: true,
        get() { return activeFlag; },
        set(v) { activeFlag = v; try { syncObserver(); } catch (_) {} },
      });
    } catch (_) {}
    syncObserver();
    // Страховочный свип; в фоне scheduleSweep выходит сразу
    setInterval(scheduleSweep, 8000);
    return true;
  })();`;
}

export { voiceTranscribeButtonsScript };
