/* iPad 版のゲーム・一覧・復習ノートが同じブラウザ内で共有する記録。 */
(function () {
  'use strict';

  const context = document.currentScript.dataset;
  const prefix = 'pg-note-v1:';
  const intervals = [1, 3, 7];
  const maxRecords = 2000;
  const perDay = 10;

  function player() {
    try {
      return window.__ipadPlayer || localStorage.getItem('ipad-player') || 'me';
    } catch (error) {
      return 'me';
    }
  }

  function day(offset = 0, from = new Date()) {
    const d = new Date(from.getTime());
    d.setDate(d.getDate() + offset);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
      .map(part => String(part).padStart(2, '0')).join('-');
  }

  function nextDay(from, interval) {
    return day(interval, new Date(from + 'T12:00:00'));
  }

  // 2026-12-22 に名前を変えたゲーム。前の名前で残っている記録は、読み込むときに今の名前へ読み替える。
  const renamed = {
    '頭部CTよみ道場': '頭部CT道場',
    '頭部MRIよみ道場': '頭部MRI道場',
    '核医学よみ道場': '核医学道場',
    '脳波よみ道場': '脳波道場',
    '睡眠よみ道場': '睡眠道場',
    '評価尺度の道場': '評価尺度道場',
    '当直明けの病棟': '隔離・拘束の回診',
    '病棟の一週間': '入院の算定'
  };

  function load(name) {
    try {
      const events = JSON.parse(localStorage.getItem(prefix + name) || '[]');
      if (!Array.isArray(events)) return [];
      for (const event of events) if (event && renamed[event.app]) event.app = renamed[event.app];
      return events;
    } catch (error) {
      return null;
    }
  }

  function save(name, events) {
    try {
      if (events.length) localStorage.setItem(prefix + name, JSON.stringify(events.slice(-maxRecords)));
      else localStorage.removeItem(prefix + name);
      return true;
    } catch (error) {
      return false;
    }
  }

  // 文字の履歴と画像を別々に保存する。画像はブラウザ内の IndexedDB に置く。
  let mediaDatabase;
  function openMedia() {
    if (!mediaDatabase) {
      mediaDatabase = new Promise((resolve, reject) => {
        const request = indexedDB.open('pg-note-media', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('images');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }).catch(() => null);
    }
    return mediaDatabase;
  }

  function imageData({ source, label, sides }) {
    try {
      const image = typeof source === 'string' ? source : source.toDataURL('image/png');
      return /^data:image\/(?:png|jpeg|webp);base64,/.test(image) ? { image, label, sides } : null;
    } catch (error) {
      return null;
    }
  }

  async function saveMedia(name, key, visuals) {
    try {
      const images = visuals.map(imageData).filter(Boolean);
      if (!images.length) return;
      const database = await openMedia();
      if (!database || !(load(name) || []).some(event => event.media === key)) return;
      const transaction = database.transaction('images', 'readwrite');
      transaction.objectStore('images').put(images, [name, key]);
    } catch (error) {
      // 容量制限などで画像を保存できない場合も、文字の記録は使える。
    }
  }

  async function readMedia(card) {
    if (!card.media) return [];
    const name = player();
    const database = await openMedia();
    if (!database) return [];
    return new Promise(resolve => {
      const request = database.transaction('images').objectStore('images').get([name, card.media]);
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => resolve([]);
    }).catch(() => []);
  }

  async function pruneMedia(name, removed) {
    const keys = new Set(removed.map(event => event.media).filter(Boolean));
    if (!keys.size) return;
    try {
      const database = await openMedia();
      if (!database) return;
      for (const event of load(name) || []) keys.delete(event.media);
      const store = database.transaction('images', 'readwrite').objectStore('images');
      for (const key of keys) store.delete([name, key]);
    } catch (error) {
      // 画像の整理と文字の履歴の操作は独立させる。
    }
  }

  function progress(events, today) {
    const questions = new Map();
    const misses = [];
    let reviewed = 0;
    for (const event of events) {
      let question = questions.get(event.id);
      if (!question) {
        question = { id: event.id, app: event.app, group: event.group, step: 0 };
        questions.set(event.id, question);
      }
      if (event.review && event.day === today) reviewed++;
      if (!event.correct) {
        question.lastMiss = event;
        question.resolved = false;
        question.step = 0;
        question.due = nextDay(event.day, intervals[0]);
        misses.push(event);
      } else if (question.lastMiss && (!event.from || event.from === attemptKey(question.lastMiss))) {
        question.resolved = true;
        if (event.day > question.lastMiss.day) question.overcome = true;
        if (question.due && event.day >= question.due && event.review) {
          question.step++;
          question.due = question.step < intervals.length
            ? nextDay(event.day, intervals[question.step]) : null;
        }
      }
    }
    const due = Array.from(questions.values())
      .filter(question => question.due && question.due <= today)
      .sort((a, b) => a.due.localeCompare(b.due)
        || Number(b.lastMiss.sure) - Number(a.lastMiss.sure)
        || a.lastMiss.at - b.lastMiss.at);
    return { questions, misses, due: due.slice(0, Math.max(0, perDay - reviewed)) };
  }

  function snapshot(name = player()) {
    const events = load(name);
    const today = day();
    const result = progress(events || [], today);
    result.available = events !== null;
    // 同じ問いを何度間違えても、直近の未解決の一件だけを表示する。
    result.retryNow = Array.from(result.questions.values())
      .filter(q => q.lastMiss && !q.resolved && q.due > today)
      .map(q => q.lastMiss).reverse().sort((a, b) => b.at - a.at);
    result.overcome = Array.from(result.questions.values()).filter(q => q.overcome).length;
    return result;
  }

  function attemptKey(event) {
    return event.attempt || JSON.stringify([event.id, event.at]);
  }

  function link(mode, params = {}) {
    const base = context.where || '';
    const query = new URLSearchParams(params).toString();
    return base ? base.split('#')[0] + '#' + mode + (query ? '?' + query : '') : '';
  }

  function sourceLink(card) {
    // 以前の履歴には問題を指す情報が少ない。既知のIDと保存済み画像を使う。
    const where = card.where || '';
    if (where.includes('?')) return where;
    let id;
    try { id = JSON.parse(card.id)[1]; } catch (error) { return where; }
    const parts = where.split('#');
    let mode = parts[1];
    let params;
    if (card.app === '睡眠道場' && card.media) {
      mode = 'saved';
      params = { image: card.media };
    } else if (card.app === '頭部CT道場' && typeof id === 'string') {
      const structure = /^(real|atlas)-(\d+)-(.+)$/.exec(id);
      if (structure) params = { slice: structure[2], structure: structure[3] };
      else if (mode === 'cases') params = { case: id };
      else if (mode === 'drill') {
        const question = /^(.*?)(\d+)$/.exec(id);
        if (question) params = { case: question[1], q: question[2] };
      }
    } else if (card.app === '頭部MRI道場' && typeof id === 'string') {
      const series = /^seq-(.+)-(\d+)-([\w*-]+)$/.exec(id);
      const question = /^(.*)-(\d+)$/.exec(id);
      if (mode === 'seqq' && series) params = { case: series[1], slice: series[2], series: series[3] };
      if (mode === 'cases' && question) params = { case: question[1], q: question[2] };
    } else if (card.app === '核医学道場' && (mode === 'read' || mode === 'order')) {
      params = { case: id };
    } else if (card.app === '脳波道場' && Array.isArray(id) && id[0] === 'conf') {
      mode = 'conf';
      params = { case: id[1], q: id[2] };
    }
    return params ? parts[0] + '#' + mode + '?' + new URLSearchParams(params) : where;
  }

  function readAttempt(media) {
    return (load(player()) || []).find(event => !event.correct && event.media === media);
  }

  function record(data, correct, visuals = []) {
    const app = data.app || context.app;
    if (!app || !data.q) return false;
    const where = data.where || context.where || '';
    const name = player();
    const events = load(name);
    if (!events) return false;
    const now = new Date();
    const attempt = correct ? null : (window.crypto?.randomUUID?.() || now.getTime() + '-' + Math.random());
    const identity = [context.where || where || app, data.id || data.q];
    if (data.independent && attempt) identity.push(attempt);
    const event = {
      id: JSON.stringify(identity),
      app, group: data.group || context.group || '',
      at: now.getTime(), day: day(0, now), correct, sure: data.sure === true
    };
    if (!correct) {
      Object.assign(event, {
        q: data.q, picked: data.picked || '', answer: data.answer || '', why: data.why || '',
        attempt, where, context: data.context || '', options: Array.isArray(data.options) ? data.options : []
      });
    }
    if (!correct && visuals.length) event.media = attempt;
    const saved = save(name, events.concat(event));
    if (saved && event.media) saveMedia(name, event.media, visuals);
    if (saved && events.length >= maxRecords) pruneMedia(name, [events[0]]);
    return saved;
  }

  function review(card, picked, sure, scheduled) {
    const name = player();
    const events = load(name);
    if (!events) return { saved: false };
    const now = new Date();
    const today = day(0, now);
    const state = progress(events, today);
    const question = state.questions.get(card.id);
    const key = attemptKey(card);
    const miss = events.find(event => !event.correct && attemptKey(event) === key);
    if (!miss || (scheduled && (!state.due.includes(question) || question.lastMiss !== miss))) return null;

    const correct = picked === miss.answer;
    const event = correct
      ? { id: miss.id, app: miss.app, group: miss.group }
      : { ...miss, picked };
    Object.assign(event, {
      at: now.getTime(), day: today, correct, sure: sure === true,
      from: attemptKey(miss), review: state.due.includes(question) && question.lastMiss === miss
    });
    if (!correct) Object.assign(event, {
      attempt: window.crypto?.randomUUID?.() || now.getTime() + '-' + Math.random()
    });
    const saved = save(name, events.concat(event));
    if (saved && events.length >= maxRecords) pruneMedia(name, [events[0]]);
    return { correct, saved };
  }

  function erase(date) {
    const name = player();
    const events = load(name);
    if (events === null) return !date && save(name, []);
    const keep = date ? events.filter(event => event.day !== date) : [];
    const saved = save(name, keep);
    if (saved) pruneMedia(name, events);
    return saved;
  }

  window.PG_NOTE = {
    player, day, snapshot, erase, review,
    readMedia, readAttempt, link, sourceLink,
    miss: (data, visuals) => record(data, false, visuals),
    hit: data => record(data, true)
  };
})();
