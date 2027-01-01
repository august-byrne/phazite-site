// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listening page does (ListeningPage.astro): the player (player.ts), and the notes, each written at a moment of
// the song and kept in the listener's browser (notes.ts) or, on a song that came by a link, for everyone who has that
// (shared-notes.ts), who can reply to them (replies.ts). It shows the song (timeline.ts), with a bubble over the pointer for
// the note that is open or being written there and for those it plays past (passing.ts), or else all the notes (list.ts).
// Of a song with several mixes one plays, and all of this goes along as another does (mixes.ts). Of a mix that came with
// its stems a listener can have some off (stem-switch.ts).

import { barsLit, getRowID, makeNote, NoteList, restTime, type NoteActions, type NoteOffer } from './list';
import { MixSwitch } from './mixes';
import { countNotes, findMoment, isPlace, keep, keptName, makeID, makePlace, Notes, readKept, writeNotes } from './notes';
import type { Note, NoteKeeper } from './notes';
import { makeOffer } from './offer';
import { bringIntoView, clone, find, keepFocus, setAttribute, setText, showEachIn, takeKeys, whenLetGo } from './page';
import type { Shown } from './page';
import { PassingNotes } from './passing';
import { Player } from './player';
import { Replies, type Draft as ReplyDraft } from './replies';
import { SharedNotes } from './shared-notes';
import {
	clampTime,
	describeBar,
	formatDay,
	formatExactTime,
	getBarAt,
	getBarPlace,
	getSectionAt,
	getTimeAt,
	parseTime,
	type Mix,
	type Song,
} from './song';
import { StemSwitch } from './stem-switch';
import { Timeline } from './timeline';

/** What the page shows: the song, where notes are written, or all of them. */
type View = 'song' | 'notes';

/** A note being written: a new one, or one there is, again. */
type Draft = Pick<Note, 'id' | 'place' | 'at' | 'stem' | 'text' | 'name'>;

/** What a keyboard on the screen covers at least, in pixels: more than the browser's own bars, which come and go. */
const leastKeyboard = 120;

let song = JSON.parse(find('#data').textContent ?? '') as Song;
const player = new Player(song.title, song.mixes[0]);
const timeline = new Timeline(player);
const notes: NoteKeeper = song.address
	? new SharedNotes(song, player.mix, song.address)
	: new Notes(song.id, player.mix);
const replies = new Replies(notes, song.id);
const passing = new PassingNotes(notes, player);
const mixes = new MixSwitch();
const stems = new StemSwitch(player);
const keptDraft = `phazite-draft-${song.id}`;
const goneText = 'The note you were replying to is gone.';

const card = find('#card');
const add = find('#add');
const addLabel = find('span:last-child', add);
const textToCopy = find<HTMLTextAreaElement>('#text-to-copy');
const form = find<HTMLFormElement>('#writing');
const timeField = find<HTMLInputElement>('#note-time');
const earlier = find('#time-back');
const later = find('#time-on');
const textField = find<HTMLTextAreaElement>('#note-text');
const nameField = find<HTMLInputElement>('#note-name');

let view: View = 'song';
let open: string | undefined; // the note that is open, by its ID: the one pressed last
let openedAt = 0; // where the song was then, in seconds
let writing: Draft | undefined;
let hasBegun = replies.last !== undefined; // whether a reply was being written when the page closed, until its note is there
let offers: readonly NoteOffer[] = []; // what can be had back, the last one last
let offered: NoteOffer | undefined; // the one the card shows where no note is open
let lost: readonly ReplyDraft[] = []; // what was being written to notes that are gone, as far as that shows
let onCard: ReadonlyMap<string, Shown<Note | NoteOffer>> = new Map(); // what the card shows
let getTextToCopy = () => ''; // what is written out there, as it is now
let goesBackTo: number | undefined; // how far all the notes were scrolled, if the listener came from there to change one
let goesOnAt: number | undefined; // where the song goes on, if it played when the listener began to write
let isCarried = false; // whether the note being written goes along as the listener moves the strip
const unsaid = { done: '', news: '' }; // what a screen reader is to say next, of what the listener did and of the song
let speaking: ReturnType<typeof setTimeout> | undefined;
let untilRest: ReturnType<typeof setTimeout> | undefined; // what others changed shows then
let arrived: Song | undefined; // what became of the song meanwhile, which shows then too

//==============================================================================
// The two views.

function showView(next: View) {
	view = next;
	document.documentElement.dataset.view = view;
	for (const link of document.querySelectorAll<HTMLAnchorElement>('.views a'))
		link.setAttribute('aria-current', String(link.hash === `#${view}`));
	textToCopy.hidden = true;
	find('#first').hidden = true;
	// All the notes have it in its place.
	offered = undefined;
	showPlaces();
	if (view === 'notes') {
		showList();
		showCard();
		list.start(goesBackTo);
		goesBackTo = undefined;
	} else {
		scrollTo(0, 0);
		// Of the notes only one that the song is at, or that is just being replied to.
		const note = notes.find(open);
		openNote(note && (isNear(note.at) || replies.isWriting(open)) ? open : undefined);
		bringIntoView(form);
	}
	followSong();
}

/** Goes to the song, where notes are written. The listener goes back once this one is, or with the browser's button. */
function goToSong() {
	if (view === 'song') return;
	goesBackTo = scrollY;
	// The browser would go back to where they were, but the note may be elsewhere then.
	history.scrollRestoration = 'manual';
	history.pushState(null, '', '#song');
	showView('song');
}

function goBack() {
	if (goesBackTo === undefined) return;
	showView('notes');
	history.back();
}

function readView(): View {
	return location.hash === '#notes' ? 'notes' : 'song';
}

//==============================================================================
// The notes.

const actions: NoteActions = {
	hear(note) {
		player.goTo(note.at);
		// Where it is open already, its button keeps the keyboard.
		if (open === note.id) openedAt = player.seconds;
		else openNote(note.id);
		player.play();
	},
	edit({ id, place, at, stem, text, name }) {
		openForm({ id, place, at, stem, text, name });
	},
	remove(note) {
		const draft = writing?.id === note.id ? writing : undefined;
		const isLost = draft && isWritten();
		notes.remove(note.id);
		if (draft) {
			// Its form goes too, and the song waits for that no longer.
			writing = undefined;
			goesOnAt = undefined;
			keepDraft();
		}
		if (isLost) offerDraft(draft);
		const it: NoteOffer = {
			...note,
			kind: 'removed',
			text: 'Note deleted.',
			haveBack: () => putBack(note),
			putAway: () => putAway(() => withdraw(it)),
		};
		offer(it);
		showNotes();
		bringToOffer(it);
	},
};
const list = new NoteList(player, actions, replies);

function showNotes() {
	const all = notes.getAll();
	// What was deleted may be there again: with other words, say, or from another tab.
	offers = offers.filter(({ kind, id }) => kind !== 'removed' || !notes.find(id));
	showList();
	form.hidden = !writing;
	showCard();
	showPlaces();

	find('#count').textContent = all.length > 0 ? String(all.length) : '';
	find('#copy').hidden = all.length === 0;
	textToCopy.hidden = true;
	find('#how').hidden = all.some(({ isOthers }) => !isOthers);
	find('#none').hidden = all.length + getOffers().length > 0 || !notes.isLoaded;
	const where = notes.describe();
	const kept = find('#kept');
	kept.hidden = !where;
	kept.classList.toggle('warning', where?.isWarning ?? false);
	setText(kept, where?.text ?? '');
	lost = replies.lost;
	followSong();
}

function showList() {
	list.show(notes.getAll(), getOffers());
}

/** Shows the notes anew, as someone else changed them: another tab, or another listener. */
function showChanged() {
	const isCopied = document.activeElement === textToCopy;
	const goesAlong = player.isPlaying && list.isWithSong;
	const replying = document.activeElement?.closest<HTMLElement>('.replies form');
	const before = lost;
	list.keepPlace(() => {
		keepFocus(showNotes);
		if (isCopied) showText();
	});
	if (goesAlong) list.goToSong();
	if (replying && !replying.isConnected) goOnFrom(replying);
	else if (lost.some(({ id }) => !before.some((draft) => draft.id === id))) say(goneText, 'news');
}

/** Has the keyboard go on from a form for a reply that went from under its listener's hands. */
function goOnFrom({ dataset }: HTMLElement) {
	const note = notes.find(dataset.note);
	// Another tab sent it.
	if (note) return bringTo(note, '.reply');
	const draft = lost.find(({ id }) => id === dataset.reply);
	if (draft) return bringToOffer(makeLost(draft));
	find('#play').focus({ preventScroll: true });
	say(goneText, 'news');
}

/** The same, but neither from under a finger that is just pressing one nor while the page moves, which would stop it. */
function showOthers() {
	clearTimeout(untilRest);
	if (list.isMoving) {
		untilRest = setTimeout(notes.onChange, restTime);
		return;
	}
	if (arrived) takeSongAnew(arrived);
	arrived = undefined;
	showChanged();
	if (hasBegun && notes.isLoaded) goOnWriting();
}

/** Goes on with the reply that was being written when the page closed, unless its listener has begun something else. */
function goOnWriting() {
	hasBegun = false;
	const draft = replies.last;
	if (!draft || writing || open || player.isPlaying) return;
	const note = notes.find(draft.note);
	if (!note) return openNote(draft.note);
	player.goTo(note.at);
	replies.goOn(draft);
}

/** Opens a note, or none: on the card over the pointer, and among the others. */
function openNote(id: string | undefined) {
	open = id;
	openedAt = player.seconds;
	// The form for a reply to another goes, if nothing is written there.
	if (replies.leave(id)) showList();
	list.setOpen(id);
	showCard();
}

/** Shows on the card the note that is open, or else what can be had back, unless a note is written or all of them show. */
function showCard() {
	const hadFocus = card.contains(document.activeElement);
	const it = view === 'song' && !writing ? (notes.find(open) ?? findOffer()) : undefined;
	keepFocus(() =>
		passing.slide(() => {
			onCard = showEachIn(card, it ? [it] : [], onCard, getRowID, makeCard);
			card.hidden = !it;
			stems.cover(!!it || !!writing);
			if (it) bringIntoView(card);
		})
	);
	// Where the space bar goes on playing and stopping the song.
	if (hadFocus && !card.contains(document.activeElement)) find('#play').focus({ preventScroll: true });
}

function makeCard(it: Note | NoteOffer): Shown<Note | NoteOffer> {
	if ('kind' in it) return makeOffer(it);
	const note = makeNote(it, player, actions, replies);
	const close = clone('#close');
	close.addEventListener('click', () => openNote(undefined));
	note.element.append(close);
	return note;
}

/** What the card offers where no note shows: a reply that was being written to the open one, which is gone, say. */
function findOffer() {
	const lost = replies.lost.find(({ note }) => note === open);
	if (lost) return makeLost(lost);
	return offered && offers.includes(offered) ? offered : undefined;
}

/** All that can be had back. */
function getOffers() {
	return [...offers, ...replies.lost.map(makeLost)];
}

/** Offers something to have back: among the notes, and on the card, until something else is there. */
function offer(it: NoteOffer) {
	offers = [...offers.filter((other) => getRowID(other) !== getRowID(it)), it];
	offered = it;
	open = undefined;
}

function withdraw(it: NoteOffer) {
	offers = offers.filter((other) => other !== it);
}

/** Has something be offered no more. */
function putAway(letGo: () => void) {
	letGo();
	showNotes();
	find('#play').focus();
}

/** Has the keyboard at what brings something back. */
function bringToOffer(it: NoteOffer) {
	const place = view === 'song' ? card : list.reveal(it);
	if (!place) return;
	find('.link', place).focus({ preventScroll: true });
	say(it.text);
}

/** What was being written to a note that is gone, to have it elsewhere. */
function makeLost(draft: ReplyDraft): NoteOffer {
	return {
		...draft,
		kind: 'lost',
		at: findMoment(player.mix, draft.place),
		made: Infinity,
		text: goneText,
		action: 'Copy reply',
		haveBack: () => copy(() => draft.text, 'Reply copied.'),
		putAway: () => putAway(() => replies.drop(draft)),
	};
}

function putBack({ isDone, ...note }: Note) {
	notes.put(note);
	showNotes();
	bringTo(note);
}

/** Opens a note, and has the keyboard go on from there, or from a part of it, if it is there. */
function bringTo(note: Note, part?: string) {
	openNote(note.id);
	const place = view === 'song' ? card : list.reveal(note);
	((part && place?.querySelector<HTMLElement>(part)) || place)?.focus({ preventScroll: true });
	keepFormInView();
}

/** Has no note show over the pointer, but for one that is just being replied to. */
function closeNotes() {
	if (!replies.isWriting(open)) openNote(undefined);
	passing.clear();
}

/** Has everything that shows a note go along with the song. */
function followSong() {
	list.follow(player.seconds);
	if (view === 'notes' || writing) passing.clear();
	else passing.follow();
	// The card goes once the song has gone on for as long as a note stays lit, and then nothing takes its place.
	if (view === 'song' && open && !isNear(openedAt) && !replies.isWriting(open)) {
		offered = undefined;
		openNote(undefined);
	}

	const note = notes.find(open);
	card.classList.toggle('there', view === 'song' && note !== undefined && isAtPointer(note));
	const isThere = writing !== undefined && isAtPointer(writing);
	form.classList.toggle('there', isThere);
	setText(addLabel, writing ? 'Move note here' : 'Add note');
	setAttribute(add, 'aria-disabled', String(isThere));
}

/** Whether the song is so close to a moment that what is there is of interest. */
function isNear(at: number) {
	return Math.abs(getBarAt(player.mix, player.seconds) - getBarAt(player.mix, at)) < barsLit;
}

/** Whether a note is right where the song waits. */
function isAtPointer({ at }: Pick<Note, 'at'>) {
	return !player.isPlaying && formatExactTime(clampTime(player.mix, player.seconds)) === formatExactTime(at);
}

/** Marks the song where the notes are that show and aren't done, and, with a ring, where the one being written goes. */
function showPlaces() {
	const open = (view === 'notes' ? list.shown : notes.getAll()).filter(({ isDone }) => !isDone);
	if (view === 'notes') timeline.setMarks(open);
	else timeline.setMarks(open.filter((note) => note.id !== writing?.id), writing?.at);
	if (!writing) return;
	const bar = getBarAt(player.mix, writing.at);
	find('#note-bar').textContent = `Bar ${bar}`;
	find('#note-section').textContent = [getSectionAt(player.mix, bar)?.name, writing.stem].filter(Boolean).join(' · ');
}

/** A moment in words: "0:31.48, Bar 17, Drop". */
function describe(at: number) {
	return `${formatExactTime(at)}, ${describeBar(player.mix, getBarAt(player.mix, at))}`;
}

//==============================================================================
// The mixes.

/** Plays another mix, from the bar where the song is, or, once it has ended, anew, and has all that shows be where it is
in that. */
function takeMix(mix: Mix) {
	const before = player.mix;
	const goOver = (at: number) => clampTime(mix, getTimeAt(mix, getBarPlace(before, at)));
	// A time that was just typed is one in the mix before.
	takeTime(placeNote);
	const seconds = player.hasEnded ? 0 : goOver(player.seconds);
	openedAt = goOver(openedAt);
	if (goesOnAt !== undefined) goesOnAt = goOver(goesOnAt);
	for (const it of [writing, ...offers]) if (it) it.at = findMoment(mix, it.place);
	notes.takeMix(mix);
	player.take(mix, seconds);
	if (writing) timeField.value = formatExactTime(writing.at);
	passing.clear();
	showMixes();
	showChanged();
	timeline.show();
}

/** Shows the switches for the mixes and for this one's stems, without moving the notes from before their reader as they come
or go. */
function showMixes() {
	list.keepPlace(() => mixes.show(song.mixes, player.mix));
	stems.show();
}

/** Takes in what became of the song: a mix is new, say, or gone, and if it is the one that plays, the newest goes on. */
function takeSongAnew(next: Song) {
	const isNew = !song.mixes.some(({ number }) => number === next.mixes[0].number);
	const before = player.mix;
	song = next;
	setText(find('#song'), song.title);
	document.title = `${song.title} | Phazite`;
	player.setTitle(song.title);
	const ends = document.querySelector('#ends');
	if (ends && song.ends) ends.textContent = formatDay(song.ends);
	const newest = song.mixes[0];
	const now = song.mixes.find(({ number }) => number === before.number);
	if (!now) {
		takeMix(newest);
		say(`${before.version.name} is gone. Switched to ${newest.version.name}.`, 'news');
	} else {
		// Only the newest mix keeps its stems.
		if (before.stems && !now.stems) {
			before.stems = undefined;
			player.closeStems();
		}
		showMixes();
		if (isNew) say(`There is a new mix: ${newest.version.name}.`, 'news');
	}
	keepFormInView();
}

//==============================================================================
// Writing one.

/** Opens the form for a note, unless another is half written there: that one comes first, and the form says so. */
function openForm(draft: Draft) {
	goToSong();
	if (!isWritten()) return write(draft);
	if (draft.id !== writing?.id) {
		const first = find('#first');
		first.hidden = false;
		say(first.textContent ?? '');
	}
	textField.focus({ preventScroll: true });
	keepFormInView();
}

/** Shows the form for a note, and the song at its moment. */
function write(draft: Draft) {
	holdSong();
	writing = { ...draft, at: clampTime(player.mix, draft.at) };
	player.goTo(writing.at);
	timeField.value = formatExactTime(writing.at);
	textField.value = draft.text;
	nameField.value = draft.name;
	keepDraft();
	showNotes();
	textField.focus({ preventScroll: true });
	keepFormInView();
}

/** Has a form be in view while someone writes there, though there is more above it now, or less room: whole, or what they
are at in it. */
function keepFormInView() {
	const field = document.activeElement;
	const form = field?.closest('form');
	if (!field || !form) return;
	bringIntoView(form);
	bringIntoView(field);
}

/** Has the song wait while a note is written. It goes on after, where it was. */
function holdSong() {
	const { isPlaying } = player;
	player.pause();
	if (isPlaying) goesOnAt = player.seconds;
}

/** A hand moves the song. A note being written goes along with the strip, to its exact place, if the pointer was at it. */
function takeSong(way: 'along' | 'away') {
	closeNotes();
	// The song goes where the hand has it, not where the time was typed.
	takeTime(placeNote);
	isCarried = way === 'along' && writing !== undefined && isAtPointer(writing);
}

/** Whether the form holds something its listener wrote and hasn't saved. */
function isWritten() {
	if (!writing) return false;
	const text = writing.text.trim();
	const name = writing.name.trim();
	const before = notes.find(writing.id);
	if (!before) return text !== '';
	return isMoved(writing, before) || text !== before.text || name !== before.name || !isAboutSame(writing, before);
}

/** Whether two are about the same stem, or both about the whole mix. */
function isAboutSame(a: Pick<Note, 'stem'>, b: Pick<Note, 'stem'>) {
	return (a.stem ?? '') === (b.stem ?? '');
}

/** Whether a note is written at another moment than it is at. */
function isMoved(draft: Draft, note: Note) {
	// Times are alike if they are written alike: a tenth on and a tenth back may differ by a rounding error.
	return formatExactTime(draft.at) !== formatExactTime(clampTime(player.mix, note.at));
}

/** Keeps the form as it is, in case the page closes. */
function keepDraft() {
	if (writing) {
		writing.text = textField.value;
		writing.name = nameField.value;
	}
	const isKept = isWritten();
	keep(keptDraft, isKept ? writing : undefined);
	if (!isKept) find('#first').hidden = true;
}

/** Moves the note to a moment, and the song with it, to hear the place. */
function moveNote(at: number) {
	placeNote(at);
	player.goTo(at);
}

function placeNote(at: number) {
	if (!writing) return;
	writing.at = at;
	writing.place = makePlace(player.mix, at);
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
	else move(clampTime(player.mix, typed));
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
	if (writing) moveNote(clampTime(player.mix, writing.at + seconds));
}

/** Offers a draft that was cancelled: right after its note, or where that would be. */
function offerDraft(draft: Draft) {
	const note = notes.find(draft.id);
	const { place, at, name } = note ?? draft;
	const it: NoteOffer = {
		kind: 'unsaved',
		id: draft.id,
		place,
		at,
		made: note?.made ?? Infinity,
		name,
		get text() {
			return `${note ? 'Change to the note' : 'Note'} at ${formatExactTime(this.at)} not saved.`;
		},
		haveBack: () => {
			if (!isWritten()) withdraw(it);
			openForm({ ...draft, at: findMoment(player.mix, draft.place) });
		},
		putAway: () => putAway(() => withdraw(it)),
	};
	offer(it);
	return it;
}

function save() {
	takeTime();
	const text = textField.value.trim();
	if (!writing || !text) {
		textField.focus();
		return;
	}
	const { id, at, place, stem } = writing;
	const before = notes.find(id);
	const isKept = before && !isMoved(writing, before);
	const note: Note = {
		id,
		// One whose words alone are changed stays with the mix it was about, whichever plays.
		...(isKept ? { at: before.at, place: before.place } : { at, place }),
		stem,
		text,
		name: nameField.value.trim(),
		made: before?.made ?? Date.now(),
		// What says something else now isn't done.
		isDone: isKept && text === before.text && isAboutSame(writing, before) && before.isDone,
	};
	notes.put(note);
	keep(keptName, note.name);
	// What was cancelled of it before is of no use now.
	offers = offers.filter(({ id }) => id !== note.id);
	offered = undefined;
	stopWriting();
	bringTo(note);
	say(`Note saved at ${formatExactTime(note.at)}.`);
}

function cancel() {
	takeTime();
	const note = notes.find(writing?.id);
	const lost = writing && isWritten() ? offerDraft(writing) : undefined;
	stopWriting();
	if (lost) bringToOffer(lost);
	else if (note) bringTo(note, '.edit');
	else add.focus();
}

function stopWriting() {
	writing = undefined;
	keepDraft();
	showNotes();
	if (goesOnAt !== undefined) {
		player.goTo(goesOnAt);
		player.play();
	}
	goBack();
}

add.addEventListener('click', () => {
	if (writing && isAtPointer(writing)) return;
	// First, so that the note is right where the song waits.
	holdSong();
	const at = clampTime(player.mix, player.seconds);
	if (writing) return moveNote(at);
	const name = readKept<string>(keptName) ?? '';
	// Where one stem is on alone, it is about that.
	write({ id: makeID(), place: makePlace(player.mix, at), at, stem: stems.alone, text: '', name });
});
form.addEventListener('submit', (event) => {
	event.preventDefault();
	save();
});
takeKeys(form, save, cancel);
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
whileHeld(earlier, () => step(-0.1));
whileHeld(later, () => step(0.1));
// Pressed, these leave the keyboard where it is, so that a listener can go on writing.
for (const button of [earlier, later, add])
	button.addEventListener('mousedown', (event) => event.preventDefault());
find('#cancel').addEventListener('click', cancel);

//==============================================================================
// Sending them.

find('#copy').addEventListener('click', async () => {
	const getNotes = () => (view === 'notes' ? list.shown : notes.getAll());
	const isDone = await copy(() => writeNotes(song, player.mix, getNotes()), `${countNotes(getNotes().length)} copied.`);
	if (!isDone) return;
	const label = find('#copy span:last-child');
	label.textContent = 'Copied';
	setTimeout(() => (label.textContent = 'Copy notes'), 2000);
});

/** Copies a text and says so, or shows it, for the listener to copy, where the browser wouldn't. Returns whether it did. */
async function copy(getText: () => string, said: string) {
	try {
		await navigator.clipboard.writeText(getText());
		say(said);
		return true;
	} catch {
		getTextToCopy = getText;
		showText();
		bringIntoView(textToCopy);
		return false;
	}
}

function showText() {
	textToCopy.value = getTextToCopy();
	textToCopy.hidden = false;
	textToCopy.focus({ preventScroll: true });
	textToCopy.select();
}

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

/** Has a screen reader say something, once nothing else is to be said right after it, as when a button is held. News of
the song is said all the same. */
function say(text: string, kind: keyof typeof unsaid = 'done') {
	unsaid[kind] = text;
	clearTimeout(speaking);
	speaking = setTimeout(() => {
		find('#message').textContent = `${unsaid.done} ${unsaid.news}`.trim();
		unsaid.done = unsaid.news = '';
	}, 200);
}

player.onMove = () => {
	if (isCarried) placeNote(player.seconds);
	isCarried &&= player.isHeld;
	timeline.show();
	stems.follow();
	followSong();
};
player.onPlay = () => (goesOnAt = undefined);
player.onPlayed = (from, to) => {
	if (view === 'song' && !writing)
		passing.add(notes.getAll().filter(({ id, at, isDone }) => !isDone && at >= from && at < to && id !== open));
};
passing.onPick = (note) => bringTo(note);
timeline.onTake = takeSong;
timeline.onMapped = () => list.goToSong();
timeline.onPick = (ids) => {
	// Where one is open already, the press is for the next there.
	const note = notes.find(ids[(ids.indexOf(open ?? '') + 1) % ids.length]);
	if (!note) return;
	takeSong('away');
	player.goTo(note.at);
	if (!writing) openNote(note.id);
};
// Escape closes the notes, but not what can be had back, or else the switches for the stems.
document.addEventListener('keydown', (event) => {
	if (event.key !== 'Escape' || view !== 'song' || (event.target as Element).closest?.('form')) return;
	if (stems.isShown) stems.close();
	else closeNotes();
});
list.onFilter = () => {
	showPlaces();
	textToCopy.hidden = true;
};
list.onStep = ({ at, stem, name, text }) => {
	const where = [describe(at), stem].filter(Boolean).join(', ');
	say(`${where}. ${name && `${name}: `}${text}`);
};
window.addEventListener('hashchange', () => {
	// Unless the page went back by itself: goBack().
	if (readView() !== view) showView(readView());
	history.scrollRestoration = 'auto';
});
mixes.onPick = (number) => {
	const mix = song.mixes.find((mix) => mix.number === number);
	if (mix && mix.number !== player.mix.number) takeMix(mix);
};
stems.onOpen = () => {
	offered = undefined;
	closeNotes();
};
stems.onMove = (move) => passing.slide(move);
replies.onAct = (id, part, said) => {
	showNotes();
	const note = notes.find(id);
	if (note) bringTo(note, part);
	if (said) say(said);
};
notes.onChange = () => whenLetGo(showOthers);
notes.onLost = (note, reply) => {
	replies.takeBack(note, reply);
	notes.onChange();
};
notes.onSong = (next) => {
	arrived = next;
	notes.onChange();
};
// It may be gone: taken down, or over, or, if that is its stems, there is a newer mix.
player.onFail = () => notes.look();
player.onStemsFail = () => {
	stems.fail();
	notes.look();
};
/** Takes up what another tab did with the notes, with the replies that are being written, or with both. */
function takeUp(...keepers: readonly (NoteKeeper | Replies)[]) {
	for (const keeper of keepers) keeper.read();
	notes.onChange();
}
window.addEventListener('storage', ({ key }) => {
	const keeper = [notes, replies].find(({ keptAs }) => keptAs === key);
	if (keeper) takeUp(keeper);
});
// While the browser had the page put by, for its Back button, it may have told it nothing.
window.addEventListener('pageshow', ({ persisted }) => persisted && takeUp(notes, replies));
window.addEventListener('resize', keepFormInView);
// On most phones a keyboard on the screen leaves the window as high as it is, and covers a part of it. The page is as much
// longer meanwhile, so that a form at its end can be above that too.
visualViewport?.addEventListener('resize', () => {
	const { height, scale } = visualViewport as VisualViewport;
	const covered = innerHeight - height * scale;
	const isKeyboard = covered > leastKeyboard;
	document.documentElement.style.setProperty('--covered', isKeyboard ? `${covered}px` : '0px');
	if (isKeyboard) keepFormInView();
});

showMixes();
const kept = readKept<Partial<Draft>>(keptDraft);
if (typeof kept?.text === 'string' && typeof kept.name === 'string') {
	const { text, name } = kept;
	const stem = typeof kept.stem === 'string' ? kept.stem : undefined;
	// Where nothing says what it is about, it is at the time it has, if any.
	const place = isPlace(kept.place) ? kept.place : makePlace(player.mix, clampTime(player.mix, Number(kept.at) || 0));
	// It goes on on the mix it is about.
	mixes.onPick(place.mix);
	write({ id: kept.id ?? makeID(), place, at: findMoment(player.mix, place), stem, text, name });
} else showNotes();
showView(readView());
