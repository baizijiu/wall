(() => {
  "use strict";

  const { rooms, objects, groups, opening, cellar } = window.Wall;
  const byId = id => document.getElementById(id);
  const intro = byId("intro");
  const introText = byId("intro-text");
  const introNext = byId("intro-next");
  const viewport = byId("viewport");
  const art = byId("art");
  const background = byId("background");
  const reading = byId("reading");
  const entryText = byId("entry-text");
  const entryActions = byId("entry-actions");
  const journal = byId("journal");
  const clueGrid = byId("clue-grid");
  const board = byId("clue-board");
  const pins = byId("pinned-clues");
  const yarn = byId("yarn");
  const feedback = byId("board-feedback");
  const note = byId("journal-story");
  const toast = byId("toast");
  const saveKey = "wall-investigation-v2";
  const allWords = groups.flatMap(([words]) => words);
  const upstairsGroups = groups.slice(0, 5);
  const openingWords = opening.keywords;
  const passageMessage = "You hear a strange sound from the fireplace.";
  const altarLimitMs = 60_000;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(saveKey)) || {}; } catch {}
  const collected = new Set(Array.isArray(saved.collected) ? saved.collected.filter(word => allWords.includes(word)) : []);
  const solved = new Set(Array.isArray(saved.solved) ? saved.solved.filter(index =>
    groups[index]?.[0].every(word => collected.has(word))) : []);
  const placements = new Map([...collected].flatMap(word => {
    const position = saved.placements?.[word];
    if (!Array.isArray(position) || position.length !== 2 || !position.every(Number.isFinite)) return [];
    return [[word, [clamp(position[0], .16, .84), clamp(position[1], .12, .92)]]];
  }));
  const threads = new Map([...solved].map(index => {
    const words = saved.threads?.[index];
    return [index, Array.isArray(words) && words.length === 4 && groups[index][0].every(word => words.includes(word))
      ? words : groups[index][0]];
  }));
  let activeStory = solved.has(saved.activeStory) ? saved.activeStory : [...solved].at(-1);
  let wardrobeOpen = saved.wardrobeOpen === true;
  let room = "living";
  let inDark = false;
  let altarElapsed = Number.isFinite(saved.altarElapsed) ? Math.max(0, saved.altarElapsed) : 0;
  let altarStarted;
  let investigationEnded = false;
  let resetting = false;
  let passageAnnounced = saved.passageAnnounced === true;
  let dialogue;
  let roomPointer;
  let cluePointer;
  let hoverId;
  let toastTimer;
  let selection = [];
  let wrongGroup = false;
  let showingNote = false;
  let showingCompletedThread = false;
  const viewed = new Set();
  const tutorial = {
    complete: false,
    found: new Set(),
    placements: new Map(),
    thread: [],
  };
  const viewpoints = {};
  let camera = { x: 0, y: 0, scale: 1 };

  const music = new Audio();
  music.loop = true;
  const roomVolume = { living: .32, bedroom: .30, study: .18, cellar: .16 };
  const effects = Object.fromEntries(["click", "door", "stairs", "passage", "page"].map(name =>
    [name, new Audio(`audio/${name}.wav`)]));
  effects.click.volume = .30;
  effects.page.volume = .65;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function play(audio) {
    audio.play().catch(error => {
      if (error.name !== "NotAllowedError" && error.name !== "AbortError") {
        console.warn("Audio playback failed", audio.src, error);
      }
    });
  }

  function startMusic() {
    music.pause();
    music.src = `audio/${room}.mp3`;
    music.volume = roomVolume[room];
    play(music);
  }

  function sound(name) {
    const audio = effects[name];
    audio.currentTime = 0;
    play(audio);
  }

  function resumeMusic() {
    if (!investigationEnded && intro.hidden && music.paused) play(music);
  }
  document.addEventListener("pointerdown", resumeMusic, true);
  document.addEventListener("keydown", resumeMusic, true);

  function save() {
    if (resetting) return;
    try {
      localStorage.setItem(saveKey, JSON.stringify({
        collected: [...collected], solved: [...solved], wardrobeOpen, activeStory,
        altarElapsed: timeAtAltar(), passageAnnounced,
        placements: Object.fromEntries(placements), threads: Object.fromEntries(threads),
      }));
    } catch {}
  }

  function timeAtAltar() {
    return altarElapsed + (altarStarted === undefined ? 0 : performance.now() - altarStarted);
  }

  function trackAltar(isAtAltar) {
    altarElapsed = timeAtAltar();
    altarStarted = isAtAltar && !document.hidden && !investigationEnded ? performance.now() : undefined;
  }

  document.addEventListener("visibilitychange", () => {
    trackAltar(room === "cellar" && reading.open && !inDark);
    if (document.hidden) save();
  });
  window.addEventListener("pagehide", save);

  function resetEverything() {
    if (!window.confirm("Reset all game progress and start again?")) return;
    resetting = true;
    try { localStorage.removeItem(saveKey); } catch {}
    window.location.reload();
  }

  for (const control of document.querySelectorAll(".reset-progress")) {
    control.addEventListener("click", resetEverything);
  }

  function button(label, action) {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = label;
    control.addEventListener("click", action);
    return control;
  }

  function notice(message) {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 6500);
  }

  // Intro, object inspections, notebook entries, and both cellar levels share this renderer.
  const typing = new WeakMap();
  function typeText(target, prose, { onWord = collect, found = collected, onDone = () => {} } = {}) {
    typing.get(target)?.cancel();
    target.replaceChildren();
    const parts = [];
    let total = 0;
    function addPart(text, word) {
      if (!text) return;
      const node = word ? button("", event => onWord(event.currentTarget, word)) : document.createTextNode("");
      if (word) {
        node.className = "keyword";
        markWord(node, word, found);
        node.hidden = true;
        node.disabled = true;
      }
      const letters = Array.from(text);
      parts.push({ node, word, letters, start: total });
      total += letters.length;
      target.append(node);
    }
    let offset = 0;
    for (const match of prose.matchAll(/\{a=([^}]+)\}(.*?)\{\/a\}/gs)) {
      addPart(prose.slice(offset, match.index));
      addPart(match[2], match[1]);
      offset = match.index + match[0].length;
    }
    addPart(prose.slice(offset));

    function render(count) {
      for (const { node, word, letters, start } of parts) {
        const length = clamp(count - start, 0, letters.length);
        const visible = letters.slice(0, length).join("");
        if (node.textContent !== visible) node.textContent = visible;
        if (word) {
          node.hidden = length === 0;
          node.disabled = length < letters.length;
        }
      }
    }
    let frame = 0;
    let lastCount = 0;
    function cancel() {
      cancelAnimationFrame(frame);
      typing.delete(target);
    }
    function finish() {
      cancel();
      render(total);
      onDone();
    }
    if (reducedMotion.matches || !total) { finish(); return; }
    typing.set(target, { cancel, finish });
    const start = performance.now();
    function tick(now) {
      const count = Math.floor((now - start) / 17) + 1;
      if (count >= total) { finish(); return; }
      if (count !== lastCount) { render(count); lastCount = count; }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  }

  function reveal(target) {
    const animation = typing.get(target);
    animation?.finish();
    return Boolean(animation);
  }

  const cellarOpen = () => upstairsGroups.every((_, index) => solved.has(index));

  function announcePassage() {
    if (intro.hidden && !investigationEnded && !journal.open && !reading.open && !passageAnnounced && cellarOpen()) {
      passageAnnounced = true;
      save();
      sound("passage");
      notice(passageMessage);
    }
  }

  function markWord(control, word, found = collected) {
    control.classList.toggle("collected", found.has(word));
    control.setAttribute("aria-pressed", String(found.has(word)));
  }

  function collect(control, word) {
    sound("click");
    if (!collected.has(word)) {
      collected.add(word);
      save();
    }
    markWord(control, word);
  }

  let advanceIntro;
  function introPage(scene, text, { title = "", label = "", action, onWord, image = "" } = {}) {
    typing.get(byId("case-instructions"))?.cancel();
    intro.dataset.scene = scene;
    byId("case-files").hidden = true;
    byId("intro-copy").hidden = false;
    byId("intro-title").textContent = title;
    byId("intro-title").hidden = !title;
    const paper = byId("open-paper");
    paper.hidden = !image;
    if (image) paper.src = image;
    introNext.textContent = label;
    introNext.hidden = !label;
    advanceIntro = action;
    typeText(introText, text, { onWord, found: tutorial.found });
  }

  function openingPage(scene, next) {
    introPage(scene, opening[scene].text, { label: opening[scene].button, action: next });
  }

  function deliverFolder() {
    intro.dataset.scene = "push";
    byId("intro-copy").hidden = true;
    const [slide] = intro.querySelector(".dispatch-folder").getAnimations();
    const showFolder = () => introPage("folder", "", { label: opening.folder.button, action: showFiles });
    if (slide) slide.finished.then(showFolder, showFolder);
    else showFolder();
  }

  function showFiles() {
    const firstOpen = intro.dataset.scene === "folder";
    intro.dataset.scene = "files";
    byId("intro-copy").hidden = true;
    byId("open-paper").hidden = true;
    byId("case-files").hidden = false;
    const instructions = byId("case-instructions");
    typeText(instructions, opening.folder.text);
    const papers = byId("papers");
    papers.classList.toggle("unfold", firstOpen);
    papers.replaceChildren(...opening.documents.map((documentInfo, index) => {
      const control = button("", () => openDocument(index));
      control.title = documentInfo.title;
      control.setAttribute("aria-label", documentInfo.title);
      const image = document.createElement("img");
      image.src = documentInfo.image;
      image.alt = "";
      image.draggable = false;
      control.prepend(image);
      control.classList.toggle("read-file", viewed.has(index));
      return control;
    }));
    byId("opening-progress").textContent = `${tutorial.found.size} of ${openingWords.length} keywords found`;
    byId("case-next").hidden = viewed.size < opening.documents.length || tutorial.found.size < openingWords.length;
  }

  function openDocument(index) {
    sound("page");
    viewed.add(index);
    const file = opening.documents[index];
    introPage("document", file.text, {
      title: file.title, image: file.image, label: "Back to the documents", action: showFiles,
      onWord: (control, word) => {
        sound("click");
        tutorial.found.add(word);
        markWord(control, word, tutorial.found);
      },
    });
  }

  function showMission() {
    openingPage("mission", () => {
      intro.hidden = true;
      viewport.hidden = false;
      showRoom("living");
      announcePassage();
    });
  }

  introNext.addEventListener("click", () => {
    if (reveal(introText)) return;
    sound("page");
    advanceIntro?.();
  });
  introText.addEventListener("click", event => {
    if (!event.target.closest(".keyword")) reveal(introText);
  });
  byId("case-next").addEventListener("click", () => {
    sound("page");
    introPage("tutorial", opening.notebook, { label: "Open notebook (E)", action: toggleJournal });
  });
  openingPage("start", () => openingPage("assignment", deliverFolder));

  function updateView(useStored = false) {
    if (viewport.hidden) return;
    const { width, height } = viewport.getBoundingClientRect();
    const [artWidth, artHeight] = rooms[room].size || rooms.living.size;
    const altar = room === "cellar";
    const sceneHeight = altar ? height * .82 : height;
    const scale = Math.max(width / artWidth, sceneHeight / artHeight) * (altar ? 1 : 1.12);
    if (!scale) return;
    const maxX = Math.max(0, artWidth * scale - width);
    const maxY = Math.max(0, artHeight * scale - sceneHeight);
    const view = viewpoints[room] || { x: .5, y: altar ? .84 : .5 };
    camera = {
      x: clamp(useStored ? view.x * maxX : camera.x, 0, maxX),
      y: clamp(useStored ? view.y * maxY : camera.y, 0, maxY),
      scale,
    };
    viewpoints[room] = { x: maxX ? camera.x / maxX : view.x, y: maxY ? camera.y / maxY : view.y };
    art.style.transform = `translate(${-camera.x}px, ${-camera.y}px) scale(${scale})`;
  }

  const masks = Object.fromEntries(Object.entries(window.WallMasks).map(([id, [w, h, bits]]) =>
    [id, { w, h, bits: atob(bits) }]));

  function hitPolygon(polygon, x, y) {
    let inside = false;
    for (let i = 0, previous = polygon.length - 1; i < polygon.length; previous = i++) {
      const [a, b] = polygon[i];
      const [c, d] = polygon[previous];
      if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
    }
    return inside;
  }

  function hit(event) {
    const bounds = viewport.getBoundingClientRect();
    const x = (event.clientX - bounds.left + camera.x) / camera.scale;
    const y = (event.clientY - bounds.top + camera.y) / camera.scale;
    return rooms[room].objects.findLast(id => {
      const obj = objects[id];
      if (obj.when && obj.when !== (wardrobeOpen ? "open" : "closed")) return false;
      if (obj.polygon) return hitPolygon(obj.polygon, x, y);
      const mask = masks[id];
      if (!mask) return false;
      const u = Math.floor(x - obj.pos[0]);
      const v = Math.floor(y - obj.pos[1]);
      if (u < 0 || v < 0 || u >= mask.w || v >= mask.h) return false;
      const index = v * mask.w + u;
      return mask.bits.charCodeAt(index >> 3) & (1 << (index & 7));
    });
  }

  function hover(id) {
    if (hoverId === id) return;
    hoverId = id;
    viewport.classList.toggle("target", Boolean(id));
    const label = byId("object-name");
    label.hidden = !id;
    label.textContent = id ? objects[id].title : "";
  }

  function drawRoom() {
    background.src = room === "bedroom" && wardrobeOpen ? "images/bedroom/open.webp" : rooms[room].image;
    viewport.setAttribute("aria-label", rooms[room].title);
    viewport.classList.toggle("altar", room === "cellar");
    byId("room-controls").hidden = room === "cellar";
    hover();
    updateView(true);
  }

  function showRoom(id) {
    const changed = room !== id;
    if (room === "cellar" && changed) {
      trackAltar(false);
      save();
    }
    room = id;
    drawRoom();
    if (changed || !music.getAttribute("src")) startMusic();
  }

  function inspect(id) {
    if (!id) return;
    hover();
    const obj = objects[id];
    if (id === "hearth" && cellarOpen()) {
      sound("passage");
      openDialogue(cellar.entrance, [
        ["Go down", () => { sound("stairs"); showRoom("cellar"); upperCellar(); }],
        ["Step back", closeDialogue],
      ]);
    } else if (obj.destination) {
      sound(id === "living_stairs" ? "stairs" : "door");
      showRoom(obj.destination);
    } else if (obj.toggle) {
      sound("door");
      wardrobeOpen = !wardrobeOpen;
      drawRoom();
      save();
      if (wardrobeOpen) openDialogue(objects.bedroom_wardrobe.entries);
    } else {
      sound("click");
      openDialogue(obj.entries);
    }
  }

  function stopLooking() {
    clearTimeout(roomPointer?.timer);
    roomPointer = undefined;
    viewport.classList.remove("looking");
  }

  viewport.addEventListener("dragstart", event => event.preventDefault());
  viewport.addEventListener("contextmenu", event => { if (roomPointer) event.preventDefault(); });
  viewport.addEventListener("pointerdown", event => {
    if (room === "cellar" || roomPointer || event.button !== 0 || event.target.closest("button")) return;
    roomPointer = { id: event.pointerId, x: event.clientX, y: event.clientY, camera, moved: false };
    roomPointer.timer = setTimeout(() => {
      if (!roomPointer) return;
      roomPointer.looking = true;
      viewport.classList.add("looking");
      hover();
    }, 170);
    viewport.setPointerCapture(event.pointerId);
  });
  viewport.addEventListener("pointermove", event => {
    if (!roomPointer) {
      hover(event.pointerType === "touch" || event.target.closest("#room-controls") ? undefined : hit(event));
      return;
    }
    if (event.pointerId !== roomPointer.id) return;
    if (Math.hypot(event.clientX - roomPointer.x, event.clientY - roomPointer.y) > 6) roomPointer.moved = true;
    if (!roomPointer.looking) return;
    camera = {
      ...camera,
      x: roomPointer.camera.x + roomPointer.x - event.clientX,
      y: roomPointer.camera.y + roomPointer.y - event.clientY,
    };
    updateView();
  });
  viewport.addEventListener("pointerup", event => {
    if (event.pointerId !== roomPointer?.id) return;
    const looking = roomPointer.looking || roomPointer.moved;
    stopLooking();
    if (!looking) inspect(hit(event));
  });
  viewport.addEventListener("pointerleave", () => { if (!roomPointer) hover(); });
  viewport.addEventListener("pointercancel", stopLooking);
  viewport.addEventListener("lostpointercapture", stopLooking);
  new ResizeObserver(() => updateView(true)).observe(viewport);

  function openDialogue(entries, choices = [], { dark = false, page = 0 } = {}) {
    trackAltar(room === "cellar" && !dark);
    dialogue = { entries, choices, page };
    inDark = dark;
    reading.classList.toggle("dark", dark);
    reading.classList.toggle("altar-dialogue", room === "cellar" && !dark);
    if (!reading.open) reading.showModal();
    drawEntry();
  }

  function drawEntry() {
    const { entries, choices, page } = dialogue;
    const entry = entries[page];
    const title = byId("entry-title");
    title.textContent = entry.title || "";
    title.hidden = !entry.title;
    const hasNext = page + 1 < entries.length;
    entryActions.replaceChildren();
    const actions = investigationEnded ? [] : hasNext ? [["Continue", () => { dialogue.page++; drawEntry(); }]]
      : choices.length ? choices : [["Close", closeDialogue]];
    const controls = actions.map(([label, action]) => button(label, () => {
      if (reveal(entryText)) return;
      sound("click");
      action();
    }));
    entryActions.append(...controls);
    const waitForChoices = !hasNext && choices.length > 1;
    if (waitForChoices) for (const control of controls) control.hidden = true;
    typeText(entryText, entry.text, { onDone: () => {
      if (waitForChoices) for (const control of controls) control.hidden = false;
    } });
  }

  function closeDialogue() {
    reading.close();
  }

  function leaveCellar() {
    closeDialogue();
    sound("stairs");
    showRoom("living");
  }

  function upperCellar(atEnd = false) {
    openDialogue(cellar.upper, [
      ["Continue down", () => {
        sound("stairs");
        openDialogue(cellar.lower, [["Feel your way back to the altar", () => upperCellar(true)]], { dark: true });
      }],
      ["Go back to the living room", leaveCellar],
    ], { page: atEnd ? cellar.upper.length - 1 : 0 });
  }

  reading.addEventListener("click", event => {
    if (!event.target.closest("button")) {
      if (!reveal(entryText) && entryActions.querySelectorAll("button").length === 1) entryActions.querySelector("button").click();
    }
  });
  reading.addEventListener("cancel", event => {
    if (investigationEnded) {
      event.preventDefault();
      return;
    }
    if (room !== "cellar") return;
    event.preventDefault();
    if (inDark) upperCellar(true);
    else leaveCellar();
  });
  reading.addEventListener("close", () => {
    typing.get(entryText)?.cancel();
    inDark = false;
    announcePassage();
  });

  const inTutorial = () => !intro.hidden && intro.dataset.scene === "tutorial";
  const isUsed = word => inTutorial() ? tutorial.thread.includes(word)
    : [...solved].some(index => groups[index][0].includes(word));
  const wordPool = () => inTutorial() ? [...tutorial.found] : [...collected];
  const boardPlacements = () => inTutorial() ? tutorial.placements : placements;
  const activeThread = () => inTutorial() ? tutorial.thread : threads.get(activeStory) || [];
  const defaultPositions = [[.27, .24], [.72, .32], [.30, .57], [.69, .73]];

  function boardWords() {
    const pinned = boardPlacements();
    const pending = wordPool().filter(word => pinned.has(word) && !isUsed(word));
    const completed = activeThread();
    return pending.length && !showingCompletedThread ? pending : [...pending, ...completed];
  }

  function positionFor(word) {
    return boardPlacements().get(word) || defaultPositions[activeThread().indexOf(word)] || defaultPositions[0];
  }

  function newPosition() {
    const grid = [0.18, 0.35, 0.5, 0.65, 0.82].flatMap(x =>
      [.15, .28, .42, .56, .70, .84].map(y => [x, y]));
    const occupied = boardWords().filter(word => !isUsed(word));
    const points = occupied.length < 4 ? defaultPositions : grid;
    const [position] = points
      .map(point => [point, Math.min(...occupied.map(word => {
        const [x, y] = positionFor(word);
        return Math.hypot((x - point[0]) * 1.4, y - point[1]);
      }))])
      .sort((a, b) => b[1] - a[1]);
    return position[0];
  }

  function positionPin(control, [x, y]) {
    control.style.left = `${x * 100}%`;
    control.style.top = `${y * 100}%`;
  }

  function drawYarn() {
    const { width, height } = board.getBoundingClientRect();
    if (!width || !height) return;
    const dpi = window.devicePixelRatio || 1;
    yarn.width = Math.round(width * dpi);
    yarn.height = Math.round(height * dpi);
    const ctx = yarn.getContext("2d");
    ctx.scale(dpi, dpi);
    ctx.lineCap = "round";
    ctx.globalAlpha = wrongGroup ? .55 : 1;
    const threadColor = getComputedStyle(yarn).getPropertyValue("--thread").trim();
    const visible = new Set(boardWords());
    const line = selection.length ? selection : activeThread().filter(word => visible.has(word));
    for (let index = 1; index < line.length; index++) {
      const [ax, ay] = positionFor(line[index - 1]);
      const [bx, by] = positionFor(line[index]);
      const x = ax * width, y = ay * height;
      const dx = (bx - ax) * width, dy = (by - ay) * height;
      const sag = clamp(Math.hypot(dx, dy) * .15, 5, 29);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(x + dx * .32, y + dy * .32 + sag, x + dx * .68, y + dy * .68 + sag, x + dx, y + dy);
      ctx.save();
      ctx.shadowColor = "#06122a99";
      ctx.shadowOffsetY = 2;
      ctx.shadowBlur = 2.5;
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = "#001b57";
      ctx.stroke();
      ctx.restore();
      ctx.lineWidth = 2.25;
      ctx.strokeStyle = threadColor;
      ctx.stroke();
      ctx.setLineDash([.8, 2.1]);
      ctx.lineWidth = .65;
      ctx.strokeStyle = "#99adf5";
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function refreshBoard() {
    for (const control of pins.children) {
      control.setAttribute("aria-pressed", String(selection.includes(control.dataset.word)));
    }
    drawYarn();
  }

  function chooseWord(word) {
    const hideLastThread = showingCompletedThread;
    showingCompletedThread = false;
    if (wrongGroup) { selection = []; wrongGroup = false; }
    if (selection.includes(word)) selection = selection.filter(item => item !== word);
    else selection.push(word);
    sound("click");
    if (selection.length < 4) {
      feedback.textContent = selection.length ? `${selection.length} of 4 linked` : "";
      if (hideLastThread) {
        drawJournal();
        [...pins.children].find(control => control.dataset.word === word)?.focus();
      } else {
        refreshBoard();
      }
      return;
    }
    const practice = inTutorial();
    const match = practice ? -1 : groups.findIndex(([words]) => words.every(item => selection.includes(item)));
    if (practice ? !openingWords.every(word => selection.includes(word)) : match < 0) {
      wrongGroup = true;
      feedback.textContent = "Those four don’t fit. Click a keyword to start a new thread.";
      refreshBoard();
      return;
    }
    const wasOpen = cellarOpen();
    if (practice) {
      tutorial.thread = [...selection];
      tutorial.complete = true;
    } else {
      threads.set(match, [...selection]);
      solved.add(match);
      activeStory = match;
    }
    selection = [];
    showingNote = false;
    showingCompletedThread = true;
    save();
    drawJournal();
    if (practice) {
      feedback.textContent = "The missing reporters. Close the notebook to continue.";
      byId("journal-close").focus();
    } else {
      const ready = `${groups[match][1]} is ready to read.`;
      feedback.textContent = !wasOpen && cellarOpen() ? `${ready} ${passageMessage}` : ready;
      byId("view-notes").focus();
    }
  }

  function placeWord(word, position, focus = false) {
    boardPlacements().set(word, position);
    showingNote = false;
    showingCompletedThread = false;
    if (wrongGroup) { selection = []; wrongGroup = false; feedback.textContent = ""; }
    if (!inTutorial()) save();
    drawJournal();
    if (focus) [...pins.children].find(control => control.dataset.word === word)?.focus();
  }

  function unpin(word) {
    boardPlacements().delete(word);
    selection = selection.filter(item => item !== word);
    if (wrongGroup) selection = [];
    wrongGroup = false;
    feedback.textContent = selection.length ? `${selection.length} of 4 linked` : "";
    if (!inTutorial()) save();
    drawJournal();
  }

  function drawJournal() {
    board.hidden = showingNote;
    feedback.hidden = showingNote;
    note.hidden = !showingNote;
    const pinned = boardPlacements();
    clueGrid.replaceChildren(...wordPool().filter(word => !pinned.has(word) && !isUsed(word)).map(word => {
      const control = button(word, () => placeWord(word, newPosition(), true));
      control.dataset.word = word;
      control.title = "Drag or click to pin on the left page";
      return control;
    }));
    const words = boardWords();
    pins.replaceChildren(...words.map(word => {
      const control = button(word, () => chooseWord(word));
      control.dataset.word = word;
      control.disabled = isUsed(word);
      control.title = control.disabled ? "Connected" : "Click to link · Drag to move · Delete to unpin";
      positionPin(control, positionFor(word));
      return control;
    }));
    byId("board-empty").hidden = words.length > 0;
    byId("board-title").textContent = showingNote ? groups[activeStory][1] : "Connections";
    byId("clue-count").textContent = String(wordPool().length);
    byId("clue-hint").textContent = clueGrid.childElementCount ? "Drag or click a word to pin it. Click four pins in turn to link them." : "";
    byId("view-board").hidden = !showingNote;
    byId("view-notes").hidden = showingNote || activeStory === undefined || inTutorial();
    byId("end-investigation").hidden = !canEndInvestigation();
    const bookmarks = byId("bookmarks");
    bookmarks.hidden = inTutorial();
    bookmarks.replaceChildren(...[...solved].map(index => {
      const tab = button("", () => {
        activeStory = index;
        save();
        openNote();
      });
      tab.title = groups[index][1];
      tab.setAttribute("aria-label", groups[index][1]);
      tab.setAttribute("aria-current", String(index === activeStory));
      return tab;
    }));
    if (!showingNote && !words.length) {
      byId("board-empty").textContent = wordPool().length ? "Drag keywords here." : "Your collected keywords will appear here when pinned.";
    }
    refreshBoard();
  }

  function openNote() {
    sound("page");
    showingNote = true;
    drawJournal();
    note.scrollTop = 0;
    typeText(note, groups[activeStory][2]);
    note.focus();
  }

  function setGhostPosition(event) {
    const bounds = journal.getBoundingClientRect();
    cluePointer.ghost.style.left = `${event.clientX - bounds.left}px`;
    cluePointer.ghost.style.top = `${event.clientY - bounds.top}px`;
  }

  journal.addEventListener("pointerdown", event => {
    const control = event.target.closest("button[data-word]");
    if (event.button !== 0 || !control || control.disabled || cluePointer) return;
    cluePointer = {
      id: event.pointerId, word: control.dataset.word, x: event.clientX, y: event.clientY,
      wasPinned: pins.contains(control),
    };
  });
  journal.addEventListener("pointermove", event => {
    if (event.pointerId !== cluePointer?.id) return;
    if (!cluePointer.ghost) {
      if (Math.hypot(event.clientX - cluePointer.x, event.clientY - cluePointer.y) < 6) return;
      const ghost = document.createElement("span");
      ghost.className = "clue-ghost";
      ghost.textContent = cluePointer.word;
      ghost.setAttribute("aria-hidden", "true");
      cluePointer.ghost = ghost;
      journal.append(ghost);
      journal.setPointerCapture(event.pointerId);
      if (showingNote) {
        showingNote = false;
        drawJournal();
      }
    }
    setGhostPosition(event);
  });
  journal.addEventListener("pointerup", event => {
    if (event.pointerId !== cluePointer?.id) return;
    const { ghost, word, wasPinned } = cluePointer;
    cluePointer = undefined;
    if (!ghost) return;
    ghost.remove();
    const rect = board.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
      sound("page");
      placeWord(word, [clamp(x, .16, .84), clamp(y, .12, .92)]);
    } else if (wasPinned && event.clientX >= clueGrid.parentElement.getBoundingClientRect().left) {
      unpin(word);
    }
  });
  function cancelClueDrag() {
    cluePointer?.ghost?.remove();
    cluePointer = undefined;
  }
  journal.addEventListener("pointercancel", cancelClueDrag);
  journal.addEventListener("lostpointercapture", cancelClueDrag);
  journal.addEventListener("pointerleave", () => { if (!cluePointer?.ghost) cancelClueDrag(); });
  new ResizeObserver(drawYarn).observe(board);

  function toggleJournal() {
    if (investigationEnded || inDark || (!intro.hidden && intro.dataset.scene !== "tutorial")) return;
    sound("page");
    if (journal.open) { journal.close(); return; }
    reveal(entryText);
    reveal(introText);
    selection = [];
    wrongGroup = false;
    showingNote = false;
    showingCompletedThread = false;
    feedback.textContent = inTutorial() ? "Pin the four clues from the case file." : "";
    drawJournal();
    journal.showModal();
    drawYarn();
  }

  byId("room-notebook").addEventListener("click", toggleJournal);
  byId("journal-close").addEventListener("click", toggleJournal);
  byId("view-notes").addEventListener("click", openNote);
  byId("end-investigation").addEventListener("click", endInvestigation);

  function canEndInvestigation() {
    return intro.hidden && !investigationEnded && solved.size === groups.length;
  }

  function endInvestigation() {
    if (!canEndInvestigation()) return;
    const stayedTooLong = timeAtAltar() > altarLimitMs;
    investigationEnded = true;
    trackAltar(false);
    save();
    journal.close();
    music.pause();
    const outcome = stayedTooLong
      ? "A sharp pain builds behind your eyes. You reach for the wall as the room begins to spin. The rats won’t stop scratching inside the stone."
      : "You make it out of Exham Priory. You’ll never go back as long as you live.";
    openDialogue([{
      text: "I think I know what happened here. I’d better get out while I still can.\n\n" + outcome + "\n\nThe End",
    }], [], { dark: true });
  }
  byId("view-board").addEventListener("click", () => {
    showingNote = false;
    drawJournal();
    byId("view-notes").focus();
  });
  note.addEventListener("click", () => reveal(note));
  journal.addEventListener("close", () => {
    cancelClueDrag();
    typing.get(note)?.cancel();
    if (inTutorial() && tutorial.complete) showMission();
    announcePassage();
  });

  document.addEventListener("keydown", event => {
    if (event.key.toLowerCase() === "e" && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      toggleJournal();
      return;
    }
    if (journal.open) {
      const control = event.target.closest("#pinned-clues button:not(:disabled)");
      if (control && event.key === "Delete") {
        const word = control.dataset.word;
        unpin(word);
        [...clueGrid.children].find(item => item.dataset.word === word)?.focus();
      }
      return;
    }
    if (reading.open && !event.repeat) {
      if (event.key === "ArrowLeft" && dialogue.page > 0) {
        dialogue.page--;
        drawEntry();
      } else if (event.key === "ArrowRight" || (event.key === " " && !event.target.closest("button"))) {
        event.preventDefault();
        if (!reveal(entryText)) {
          const controls = entryActions.querySelectorAll("button");
          if (controls.length === 1) controls[0].click();
          else controls[0]?.focus();
        }
      }
      return;
    }
    if (intro.hidden && room !== "cellar") {
      const direction = { ArrowLeft: [-65, 0], ArrowRight: [65, 0], ArrowUp: [0, -65], ArrowDown: [0, 65] }[event.key];
      if (!direction) return;
      event.preventDefault();
      hover();
      camera = { ...camera, x: camera.x + direction[0], y: camera.y + direction[1] };
      updateView();
    }
  });
})();
