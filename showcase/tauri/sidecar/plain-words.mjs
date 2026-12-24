/**
 * Lists that say yes. A word that isn't here is the person's own, and is treated as if it could be a secret: it waits for the end of the sentence,
 * and next to the word "password" it stays on the Mac.
 */
const set = (...rows) => new Set(rows.flatMap((row) => row.trim().split(/\s+/)));

/** How a request to a control begins. Nothing here gives, writes, sends or looks for words. */
export const STARTS = set(`open close quit exit switch show hide scroll play pause resume skip stop go minimize maximize minimise maximise restore reload refresh mute unmute turn move put bring center centre unpause rewind
  snap make focus lock zoom launch start next previous back forward undo redo take read what what's whats where where's when when's who's how how's is are which do does
  abre abrir cierra ouvre ferme öffne schließ schließe apri chiudi abra feche otwórz открой öppna aç`);

const SMALL = set(`a an the this that these those it its it's them they there here my me i i'm we our us you your to into onto on in off of at by for from with and or then also again now please just can could would will you hydra hey okay ok so no not wait actually
  up down left right top bottom middle half side corner all other another both every last first second third fourth fifth sixth seventh eighth ninth tenth next previous one ones bit little lot more less much fully full back away over is are was do does did done
  right today today's tonight tomorrow tomorrow's yesterday morning afternoon evening week weekend month day year monday tuesday wednesday thursday friday saturday sunday um uh yeah yes thanks`);
const CONTROLS = set(`window windows tab tabs app apps application browser screen display desktop dock menu bar sidebar toolbar page pages website site address link folder folders file files document documents trash downloads
  music song songs track video videos movie movies show shows episode podcast playlist album radio sound volume speaker speakers microphone mic brightness brighter dimmer louder quieter dark light mode wifi wi fi bluetooth airdrop focus disturb stage manager control center
  settings setting preferences system notification notifications battery time date weather news calendar mail email inbox messages message notes note reminders reminder tasks task list lists events event meeting meetings agenda schedule plan
  home planning money transactions budgets budget accounts account taxes content brand routines activity entertainment tv anime discover fitness eat progress exercises agents bugs config decisions goals habits water workout
  small smaller big bigger large larger fullscreen maximized minimized open opened closed running playing front behind new recent latest`);
/** Sites and apps everyone knows by name. The apps on this Mac and the names on the screen are added when it is asked. */
const KNOWN = set(`youtube google gmail drive docs sheets slides maps photos translate gemini chrome chromium safari firefox arc edge brave finder terminal iterm ghostty warp raycast spotify apple icloud facetime imessage textedit preview calculator xcode keynote numbers
  netflix hulu disney plus hbo max prime amazon ebay etsy shopify instagram facebook messenger whatsapp telegram signal discord slack zoom teams outlook microsoft word excel powerpoint office onedrive twitter x reddit tiktok snapchat pinterest linkedin twitch
  github gitlab notion linear figma canva vercel supabase railway cloudflare stripe paypal openai chatgpt claude anthropic perplexity cursor vscode code studio visual hacker wikipedia medium substack quora airbnb uber lyft doordash booking expedia
  mercury capcut metricool higgsfield obsidian evernote dropbox trello asana todoist espn cnn bbc nyt times bloomberg yahoo bing duckduckgo soundcloud bandcamp shazam vlc blender photoshop illustrator premiere davinci resolve steam epic roblox minecraft`);

const wordsIn = (names) => new Set(names.flatMap((name) => String(name ?? '').toLowerCase().normalize('NFC').replace(/’/g, "'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? []));
/** It begins as a request to a control does. words: lower case. */
export function startsAsRequest(words) {
  const first = words.find((word) => !['um', 'uh', 'hey', 'hydra', 'okay', 'ok', 'please', 'now', 'so', 'and', 'then', 'can', 'could', 'would', 'will', 'you'].includes(word));
  return first !== undefined && STARTS.has(first);
}
/** Every word is a control, a small word, or a name that is known already. words: lower case. */
export function onlyControls(words, names = []) {
  if (!startsAsRequest(words)) return false;
  const named = wordsIn(names);
  return words.every((word) => STARTS.has(word) || SMALL.has(word) || CONTROLS.has(word) || KNOWN.has(word) || named.has(word));
}

/** What people say about a password without saying it, in the languages the sentences are read in. */
const ABOUT = set(`resend resent email emails emailed way sent send get got give gives given she he his her him they their out soon later enough article summarize leaked office house door gate printer everyone team family kids know knows find search use used uses if see like love hate
  touch id face fingerprint finde suche brauche gerade busco necesito cherche
  forgot forget forgotten lost lose reset change changed changing update updated set create need want have has had wrong incorrect correct working work works doesn't don't didn't isn't can't cannot won't it'll strong weak safe secure expired expire expires old
  saved save stored store manager managers field box page screen prompt settings help why who whose remember find look help tell know about protected protect protection policy hint strength generator generate required asking asks asked keeps keep saying says wants login log sign signin
  remind add task keychain vault 1password bitwarden lastpass dashlane password passwords passcode bank work school computer laptop mac phone iphone ipad router internet network guest fridge desk paper drawer same different twice times too short long should be been being if still never always any
  anyone else please somewhere paste copy type enter fill for netflix's reuse reused leaked hacked shared share stolen
  mi mis la el los las es era no olvidé olvidado perdí cambiar cambia restablecer incorrecta correcta segura débil fuerte caducada de del para cuál qué dónde está
  mon ma mes le est oublié j'ai perdu changer change réinitialiser incorrect faux bon expiré quel où
  mein meine meinen das der die ist ich habe vergessen falsch richtig ändern ändere zurücksetzen abgelaufen wo wie für
  mia il ho dimenticato cambia cambiare reimposta sbagliata errata scaduta minha meu esqueci mudar trocar errada redefinir
  mijn ik ben vergeten verkeerd wijzigen moje moją zapomniałem zapomniałam złe zmień мой забыл забыла неверный сбросить смени şifremi unuttum yanlış değiştir mitt har glömt fel byt tôi quên đổi sai`);
/** A sentence about a password with only plain words around it. */
export const onlyAbout = (words) => words.every((word) => ABOUT.has(word) || STARTS.has(word) || SMALL.has(word) || CONTROLS.has(word) || KNOWN.has(word) || KNOWN.has(word.replace(/'s$/, '')));
