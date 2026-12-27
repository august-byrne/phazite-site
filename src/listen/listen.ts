// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listening page does (src/pages/listen.astro): the player (player.ts), and the listener's notes, each written
// at a moment of the song, kept in their browser (notes.ts) and lit as the song comes to it.

import { countNotes, keep, Notes, readKept, sort, writeNotes, type Note } from './notes';
import { find, Player } from './player';
import { clampTime, describeBar, formatExactTime, getBarAt, getSectionAt, parseTime, type Song } from './song';
import { Timeline } from './timeline';

/** A note being written: the one with this ID again, or a new one. */
type Draft = Pick<Note, 'at' | 'text' | 'name'> & { id?: string };

const song = JSON.parse(find('#song').textContent ?? '') as Song;
const player = new Player(song);
const timeline = new Timeline(song, player);
const notes = new Notes(song.id);
const keptName = 'phazite-listener';
const keptDraft = `phazite-draft-${song.id}`;

const list = find('#notes');
const form = find<HTMLFormElement>('#writing');
const timeField = find<HTMLInputElement>('#note-time');
const earlier = find('#time-back');
const later = find('#time-on');
const useCurrent = find('#use-current');
const textField = find<HTMLTextAreaElement>('#note-text');
const nameField = find<HTMLInputElement>('#note-name');
const discarded = find('#discarded');

let writing: Draft | undefined;
let thrownAway: Draft | undefined; // the draft that was cancelled last, which can be had back
let removed: Note | undefined; // the note that was deleted last, which can be had back until another is saved
let goesOnAt: number | undefined; // where the song goes on, if it played when the listener began to write
let isCarried = false; // whether the note being written goes along as the listener moves the strip
let speaking: ReturnType<typeof setTimeout> | undefined;

//==============================================================================
// The notes.

/** The bars a note stays lit for, where no other follows it sooner. */
const barsLit = 4;

function showNotes() {
	const all = notes.getAll();
	const shown = removed ? sort([...all, removed]) : all;
	list.replaceChildren(...shown.map((note) => (note === removed ? makeRemovedItem(note) : makeItem(note))));
	placeForm();
	showDiscarded();
	showPlaces();

	find('#copy').hidden = all.length === 0;
	find('#text-to-copy').hidden = true;
	find('#hint').textContent =
		all.length === 0
			? 'Play the song, or drag it to a place. Add note puts a note at the pointer.'
			: notes.areKept
				? 'Your notes are only in this browser. Copy them to send them.'
				: 'Your notes are gone once this page closes. Copy them to keep them.';
	followSong();
}

function makeItem(note: Note) {
	const item = clone('#note');
	const time = formatExactTime(note.at);
	const place = describeBar(song, getBarAt(song, note.at));
	const version = note.version === song.version.name ? '' : note.version;
	item.id = `note-${note.id}`;
	item.dataset.at = String(note.at);
	find('.time', item).textContent = time;
	find('.place', item).textContent = place;
	find('.text', item).textContent = note.text;
	find('.name', item).textContent = [note.name, version].filter(Boolean).join(' · ');
	const play = find('.at', item);
	play.ariaLabel = `Play from ${time} ${place}`;
	play.addEventListener('click', () => {
		player.goTo(note.at);
		player.play();
	});
	const edit = find('.edit', item);
	edit.ariaLabel = `Edit the note at ${time}`;
	edit.addEventListener('click', () => {
		openForm({ id: note.id, at: note.at, text: note.text, name: note.name });
	});
	const remove = find('.delete', item);
	remove.ariaLabel = `Delete the note at ${time}`;
	remove.addEventListener('click', () => {
		notes.remove(note.id);
		removed = note;
		showNotes();
		find('#removed button').focus();
		say('Note deleted.');
	});
	return item;
}

function makeRemovedItem(note: Note) {
	const item = clone('#note-removed');
	item.id = 'removed';
	find('button', item).addEventListener('click', () => {
		notes.put(note);
		removed = undefined;
		showNotes();
		showItem(note);
	});
	return item;
}

/** Brings a note into view and to the keyboard. */
function showItem(note: Note) {
	const item = document.getElementById(`note-${note.id}`);
	item?.focus({ preventScroll: true });
	item?.scrollIntoView({ block: 'nearest' });
}

/** Lights the notes the song has just come to, and offers its time to the one being written, unless that has it. */
function followSong() {
	const last = notes.getAll().findLast((note) => note.at <= player.seconds);
	const heard = last && getBarAt(song, player.seconds) - getBarAt(song, last.at) < barsLit ? String(last.at) : undefined;
	list.querySelectorAll<HTMLElement>('.note').forEach((item) => {
		item.classList.toggle('heard', item.dataset.at === heard);
	});

	useCurrent.hidden = !writing || isAtPointer(writing);
}

/** Whether a note is right where the song waits. */
function isAtPointer({ at }: Draft) {
	return !player.isPlaying && formatExactTime(clampTime(song, player.seconds)) === formatExactTime(at);
}

/** Marks the song where the notes are, and, with a ring, where the one being written goes. */
function showPlaces() {
	timeline.setMarks(notes.getAll().filter((note) => note.id !== writing?.id), writing?.at);
	if (!writing) return;
	const bar = getBarAt(song, writing.at);
	find('#note-bar').textContent = `Bar ${bar}`;
	find('#note-section').textContent = getSectionAt(song, bar)?.name ?? '';
}

/** A moment in words: "0:31.48, Bar 17, Drop". */
function describe(at: number) {
	return `${formatExactTime(at)}, ${describeBar(song, getBarAt(song, at))}`;
}

//==============================================================================
// Writing one.

/** Opens the form for a note, unless another is still being written: that one comes first. */
function openForm(draft: Draft) {
	if (isWritten()) textField.focus();
	else write(draft);
}

/** Shows the form for a note, and the song at its moment. */
function write(draft: Draft) {
	holdSong();
	writing = { ...draft, at: clampTime(song, draft.at) };
	player.goTo(writing.at);
	timeField.value = formatExactTime(writing.at);
	textField.value = draft.text;
	nameField.value = draft.name;
	keepDraft();
	showNotes();
	textField.focus();
	form.scrollIntoView({ block: 'nearest' });
}

/** Has the song wait while a note is written. It goes on after, where it was. */
function holdSong() {
	const { isPlaying } = player;
	player.pause();
	if (isPlaying) goesOnAt = player.seconds;
}

/** Whether the form holds something its listener wrote and hasn't saved. */
function isWritten() {
	if (!writing) return false;
	const text = writing.text.trim();
	const name = writing.name.trim();
	const before = notes.find(writing.id);
	if (!before) return text !== '';
	// Times are alike if they are written alike: a tenth on and a tenth back may differ by a rounding error.
	const isMoved = formatExactTime(writing.at) !== formatExactTime(clampTime(song, before.at));
	return isMoved || text !== before.text || name !== before.name;
}

/** Keeps the form as it is, in case the page closes. */
function keepDraft() {
	if (writing) {
		writing.text = textField.value;
		writing.name = nameField.value;
	}
	keep(keptDraft, isWritten() ? writing : undefined);
}

/** Moves the note to a moment, and the song with it, to hear the place. */
function moveNote(at: number) {
	placeNote(at);
	player.goTo(at);
}

function placeNote(at: number) {
	if (!writing) return;
	writing.at = at;
	timeField.value = formatExactTime(at);
	selectTime();
	keepDraft();
	showPlaces();
	// The slider says the place itself, if the keyboard is there.
	if (!document.activeElement?.matches('#place')) say(describe(at));
}

/** Moves the note to the time typed. Text that isn't one gives way to the time it has. */
function takeTime(move = moveNote) {
	if (!writing || !isTyped()) return;
	const typed = parseTime(timeField.value);
	if (typed === undefined) timeField.value = formatExactTime(writing.at);
	else move(clampTime(song, typed));
}

/** Whether the field has another time than the note: one still being typed. */
function isTyped() {
	return writing !== undefined && timeField.value !== formatExactTime(writing.at);
}

/** Selects the time, to type another over it, if the keyboard is there. */
function selectTime() {
	if (document.activeElement === timeField && !isTyped()) timeField.select();
}

/** Moves the note this many seconds on. */
function step(seconds: number) {
	takeTime();
	if (writing) moveNote(clampTime(song, writing.at + seconds));
}

/** Puts the form where the note is that it changes, or, for a new one, under the song. */
function placeForm() {
	const item = writing?.id ? document.getElementById(`note-${writing.id}`) : null;
	item?.classList.add('editing');
	if (item) item.append(form);
	else if (discarded.nextElementSibling !== form) discarded.after(form);
	form.hidden = !writing;
}

/** Offers to have back what was cancelled. */
function showDiscarded() {
	discarded.hidden = !thrownAway;
	if (!thrownAway) return;
	const changed = notes.find(thrownAway.id);
	find('span', discarded).textContent = changed
		? `Change to the note at ${formatExactTime(changed.at)} not saved.`
		: `Note at ${formatExactTime(thrownAway.at)} not saved.`;
}

function save() {
	takeTime();
	const text = textField.value.trim();
	if (!writing || !text) {
		textField.focus();
		return;
	}
	const before = notes.find(writing.id);
	const note: Note = {
		id: writing.id ?? makeID(),
		at: writing.at,
		text,
		name: nameField.value.trim(),
		version: before?.version ?? song.version.name,
		made: before?.made ?? Date.now(),
	};
	notes.put(note);
	removed = undefined;
	keep(keptName, note.name);
	stopWriting();
	showItem(note);
	say(`Note saved at ${formatExactTime(note.at)}.`);
}

function cancel() {
	takeTime();
	const { id } = writing ?? {};
	const isLost = isWritten();
	if (isLost) thrownAway = writing;
	stopWriting();
	if (isLost) {
		find('button', discarded).focus();
		say(find('span', discarded).textContent);
	} else (id ? find('.edit', document.getElementById(`note-${id}`) ?? document) : find('#add')).focus();
}

function stopWriting() {
	writing = undefined;
	keepDraft();
	showNotes();
	if (goesOnAt === undefined) return;
	player.goTo(goesOnAt);
	player.play();
}

find('#add').addEventListener('click', () => {
	// First, so that the note is right where the song waits.
	holdSong();
	openForm({ at: player.seconds, text: '', name: readKept<string>(keptName) ?? '' });
});
form.addEventListener('submit', (event) => {
	event.preventDefault();
	save();
});
form.addEventListener('keydown', (event) => {
	if (event.isComposing) return;
	if (event.key === 'Escape') cancel();
	else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) save();
});
form.addEventListener('input', keepDraft);
// After the press that comes to it, which in WebKit puts the caret there last.
timeField.addEventListener('focus', () => setTimeout(selectTime));
timeField.addEventListener('change', () => takeTime());
// One still being typed when the page goes is kept with the rest.
document.addEventListener('visibilitychange', () => takeTime());
timeField.addEventListener('keydown', (event) => {
	if (event.key === 'ArrowUp') step(0.1);
	else if (event.key === 'ArrowDown') step(-0.1);
	else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
		takeTime();
		textField.focus();
	} else return;
	event.preventDefault();
});
useCurrent.addEventListener('click', (event) => {
	holdSong();
	moveNote(clampTime(song, player.seconds));
	// The button is gone now. The keyboard, if that pressed it, goes on in the field.
	if (event.detail === 0) timeField.focus();
});
whileHeld(earlier, () => step(-0.1));
whileHeld(later, () => step(0.1));
// Pressed, these leave the keyboard where it is, so that a listener can go on writing.
for (const button of [earlier, later, useCurrent])
	button.addEventListener('mousedown', (event) => event.preventDefault());
find('#cancel').addEventListener('click', cancel);
find('button', discarded).addEventListener('click', () => {
	const draft = thrownAway;
	thrownAway = isWritten() ? writing : undefined;
	if (draft) write(draft);
});

//==============================================================================
// Sending them.

find('#copy').addEventListener('click', async () => {
	const all = notes.getAll();
	const text = writeNotes(song, all);
	try {
		await navigator.clipboard.writeText(text);
		const label = find('#copy span:last-child');
		label.textContent = 'Copied';
		setTimeout(() => (label.textContent = 'Copy notes'), 2000);
		say(`${countNotes(all.length)} copied.`);
	} catch {
		// The browser wouldn't: the listener can, from here.
		const field = find<HTMLTextAreaElement>('#text-to-copy');
		field.value = text;
		field.hidden = false;
		field.focus();
		field.select();
	}
});

//==============================================================================

/** Has a button do what it does with a press, and over and over while it is held. */
function whileHeld(button: HTMLElement, act: () => void) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let hasActed = false;
	const again = () => {
		if (button.offsetParent === null) return;
		act();
		hasActed = true;
		timer = setTimeout(again, 60);
	};
	const letGo = () => clearTimeout(timer);
	button.addEventListener('pointerdown', (event) => {
		// A second finger's press, say, takes over from the first's.
		letGo();
		hasActed = false;
		if (event.button === 0) timer = setTimeout(again, 400);
	});
	button.addEventListener('pointerleave', letGo);
	// Anywhere: the form may have moved from under the pointer, with another tab's note.
	for (const event of ['pointerup', 'pointercancel'] as const) window.addEventListener(event, letGo);
	button.addEventListener('click', (event) => {
		// A hold ends with a click too, which does nothing more. One with the keyboard ends none.
		if (!hasActed || event.detail === 0) act();
	});
}

/** Has a screen reader say something, once nothing else is to be said right after it, as when a button is held. */
function say(text: string) {
	clearTimeout(speaking);
	speaking = setTimeout(() => (find('#message').textContent = text), 200);
}

function clone(template: string) {
	return find('li', find<HTMLTemplateElement>(template).content.cloneNode(true) as DocumentFragment);
}

function makeID() {
	return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

player.onMove = () => {
	if (isCarried) placeNote(player.seconds);
	isCarried &&= player.isHeld;
	timeline.show();
	followSong();
};
player.onPlay = () => (goesOnAt = undefined);
// The note being written goes along with the strip, to be put in its exact place, unless the pointer was elsewhere.
timeline.onTake = (way) => {
	// The song goes where the hand has it, not where the time was typed.
	takeTime(placeNote);
	isCarried = way === 'along' && writing !== undefined && isAtPointer(writing);
};
timeline.onPick = (id) => {
	const note = notes.find(id);
	if (!note) return;
	player.goTo(note.at);
	document.getElementById(`note-${id}`)?.scrollIntoView({ block: 'nearest' });
};
window.addEventListener('storage', (event) => {
	if (event.key !== notes.keptAs) return;
	notes.read();
	// The form moves with the note it changes, which takes the keyboard from it.
	const focused = document.activeElement as HTMLElement | null;
	showNotes();
	if (form.contains(focused)) focused?.focus();
});

const kept = readKept<Draft>(keptDraft);
if (typeof kept?.text === 'string' && typeof kept.name === 'string' && Number.isFinite(kept.at)) write(kept);
else showNotes();
