// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listening page does (src/pages/listen.astro): the player (player.ts), and the listener's notes, each written
// at a bar, kept in their browser (notes.ts) and lit as the song passes it.

import { countNotes, keep, Notes, readKept, writeNotes, type Note } from './notes';
import { find, Player } from './player';
import { countBars, describeBar, getSectionAt, type Song } from './song';

/** A note being written: the one with this ID again, or a new one. */
type Draft = Pick<Note, 'bar' | 'text' | 'name'> & { id?: string };

const song = JSON.parse(find('#song').textContent ?? '') as Omit<Song, 'waveform'>;
const player = new Player(song);
const notes = new Notes(song.id);
const keptName = 'phazite-listener';
const keptDraft = `phazite-draft-${song.id}`;

const list = find('#notes');
const form = find<HTMLFormElement>('#writing');
const barField = find<HTMLInputElement>('#note-bar');
const textField = find<HTMLTextAreaElement>('#note-text');
const nameField = find<HTMLInputElement>('#note-name');
const discarded = find('#discarded');

let writing: Draft | undefined;
let thrownAway: Draft | undefined; // the draft that was cancelled last, which can be had back
let removed: Note | undefined; // the note that was deleted last, which can be had back until another is saved
let goesOn = false; // whether the song played when the listener began to write

//==============================================================================
// The notes.

/** The bars a note stays lit for, where no other follows it sooner. */
const barsLit = 4;

function showNotes() {
	const all = notes.getAll();
	const shown = removed ? [...all, removed].sort((a, b) => a.bar - b.bar || a.made - b.made) : all;
	list.replaceChildren(...shown.map((note) => (note === removed ? makeRemovedItem(note) : makeItem(note))));
	placeForm();
	showDiscarded();

	document.querySelectorAll<HTMLElement>('.bar').forEach((element) => {
		element.classList.toggle('noted', all.some((note) => String(note.bar) === element.dataset.bar));
	});
	find('#copy').hidden = all.length === 0;
	find('#text-to-copy').hidden = true;
	find('#hint').textContent =
		all.length === 0
			? 'Add a note while the song plays and it goes to the bar you hear.'
			: notes.areKept
				? 'Your notes are only in this browser. Copy them to send them.'
				: 'Your notes are gone once this page closes. Copy them to keep them.';
	showHeard();
}

function makeItem(note: Note) {
	const item = clone('#note');
	const place = describeBar(song, note.bar);
	const version = note.version === song.version.name ? '' : note.version;
	item.id = `note-${note.id}`;
	item.dataset.bar = String(note.bar);
	find('.place', item).textContent = place;
	find('.text', item).textContent = note.text;
	find('.name', item).textContent = [note.name, version].filter(Boolean).join(' · ');
	const play = find('.at', item);
	play.ariaLabel = `Play from ${place}`;
	play.addEventListener('click', () => {
		player.goTo(note.bar);
		player.play();
	});
	const edit = find('.edit', item);
	edit.ariaLabel = `Edit the note at bar ${note.bar}`;
	edit.addEventListener('click', () => {
		openForm({ id: note.id, bar: note.bar, text: note.text, name: note.name });
	});
	const remove = find('.delete', item);
	remove.ariaLabel = `Delete the note at bar ${note.bar}`;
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

/** Lights the notes the song has just come to. */
function showHeard() {
	const last = notes.getAll().findLast((note) => note.bar <= player.bar);
	const heard = last && player.bar - last.bar < barsLit ? String(last.bar) : undefined;
	list.querySelectorAll<HTMLElement>('.note').forEach((item) => {
		item.classList.toggle('heard', item.dataset.bar === heard);
	});
}

//==============================================================================
// Writing one.

/** Opens the form for a note, unless another is still being written: that one comes first. */
function openForm(draft: Draft) {
	if (isWritten()) textField.focus();
	else write(draft);
}

/** Shows the form for a note. The song waits while it is written, and goes on after. */
function write(draft: Draft) {
	if (player.isPlaying) {
		goesOn = true;
		player.pause();
	}
	writing = { ...draft };
	barField.value = String(draft.bar);
	textField.value = draft.text;
	nameField.value = draft.name;
	showNotes();
	showDraft();
	textField.focus();
}

/** Whether the form holds something its listener wrote and hasn't saved. */
function isWritten() {
	if (!writing) return false;
	const text = writing.text.trim();
	const name = writing.name.trim();
	const before = notes.find(writing.id);
	return before ? text !== before.text || name !== before.name || writing.bar !== before.bar : text !== '';
}

/** Keeps the form as it is, in case the page closes, and shows the bar it is about. */
function showDraft() {
	if (writing) {
		const bar = Number(barField.value);
		if (Number.isInteger(bar) && bar >= 1 && bar <= countBars(song)) writing.bar = bar;
		writing.text = textField.value;
		writing.name = nameField.value;
	}
	keep(keptDraft, isWritten() ? writing : undefined);
	find('#note-section').textContent = writing ? (getSectionAt(song, writing.bar)?.name ?? '') : '';
	document.querySelectorAll<HTMLElement>('.bar').forEach((element) => {
		element.classList.toggle('chosen', element.dataset.bar === String(writing?.bar));
	});
}

/** Moves the note this many bars on, as far as the song goes. */
function moveNote(bars: number) {
	if (!writing) return;
	const bar = Math.min(Math.max(writing.bar + bars, 1), countBars(song));
	barField.value = String(bar);
	showDraft();
	say(describeBar(song, bar));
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
		? `Change to the note at bar ${changed.bar} not saved.`
		: `Note at bar ${thrownAway.bar} not saved.`;
}

function save() {
	const text = textField.value.trim();
	if (!writing || !text) {
		textField.focus();
		return;
	}
	const before = notes.find(writing.id);
	const note: Note = {
		id: writing.id ?? makeID(),
		bar: writing.bar,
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
	say(`Note saved at bar ${note.bar}.`);
}

function cancel() {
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
	showDraft();
	showNotes();
	if (goesOn) player.play();
	goesOn = false;
}

find('#add').addEventListener('click', () => {
	openForm({ bar: player.bar, text: '', name: readKept<string>(keptName) ?? '' });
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
form.addEventListener('input', showDraft);
barField.addEventListener('change', () => moveNote(0));
find('#cancel').addEventListener('click', cancel);
find('#bar-back').addEventListener('click', () => moveNote(-1));
find('#bar-on').addEventListener('click', () => moveNote(1));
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

function say(text: string) {
	find('#message').textContent = text;
}

function clone(template: string) {
	return find('li', find<HTMLTemplateElement>(template).content.cloneNode(true) as DocumentFragment);
}

function makeID() {
	return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

player.onBar = showHeard;
player.onPlay = () => (goesOn = false);
window.addEventListener('storage', (event) => {
	if (event.key !== notes.keptAs) return;
	notes.read();
	showNotes();
});

const kept = readKept<Draft>(keptDraft);
if (typeof kept?.text === 'string' && typeof kept.name === 'string' && Number.isInteger(kept.bar)) write(kept);
else showNotes();
