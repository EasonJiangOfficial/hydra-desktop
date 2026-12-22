"""Reads what macOS itself calls Delete, Send, Reply and the like, in every language it ships, and writes macos-names.mjs.

python3 macos-names.py            writes the file, then run node test/swiftsync.mjs --write for the hands helper
python3 macos-names.py --names F  also saves every label read, for measuring how often a name asks
"""
import collections, glob, json, os, plistlib, re, sys, unicodedata

ROOTS = ['/System/Applications/*.app/Contents', '/System/Applications/Utilities/*.app/Contents', '/System/Library/CoreServices/Finder.app/Contents/Resources', '/System/Library/Frameworks/AppKit.framework/Versions/C/Resources']
RISKY = set('''Delete|Delete…|Delete All|Delete Message|Delete Messages|Delete Conversation|Delete Note|Delete Photo|Delete Event|Delete Folder|Delete Immediately|Permanently Delete
Erase|Erase All|Remove|Remove All|Empty Trash|Move to Trash|Move to Bin|Empty Bin|Discard|Discard Changes|Don’t Save|Replace|Replace All|Reset|Uninstall
Send|Send Message|Send Anyway|Send Now|Send Later|Send Again|Undo Send|Reply|Reply All|Post|Publish|Submit|Pay|Buy|Buy Now|Purchase|Transfer|Subscribe|Unsubscribe|Confirm
Quit|Force Quit|Restart|Shut Down|Sign Out|Log Out'''.replace('\n', '|').split('|'))
RISKY |= {name.replace('’', "'") for name in RISKY}
RELATED = re.compile(r"\b(delet|remov|eras|trash|bin\b|discard|don.t save|replac|reset|uninstall|(re)?send|sent|sending|repl(y|ies)|post|publish|submit|pay|buy|purchas|transfer|subscri|unsubscri|confirm|quit|restart|shut ?down|sign(ed|ing)? out|log(ged|ging)? out|empty|wipe|revert|overwrit)", re.I)
NEITHER = re.compile(r'\b(clear|unsave|eject)', re.I)
RUN = re.compile(r'[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF]')


def key(text):
    text = re.sub(r'[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00ad]', '', unicodedata.normalize('NFKC', text))
    text = re.sub(r"[’‘`´]", "'", re.sub(r'\s+', ' ', text)).strip().lower()
    while text and not (text[0].isalnum()): text = text[1:]
    while text and not (text[-1].isalnum() or unicodedata.category(text[-1])[0] == 'M'): text = text[:-1]
    return text


def pairs(table, lang, english):
    for name, value in (table.get(lang) or {}).items():
        source = english.get(name)
        if isinstance(value, str) and isinstance(source, str): yield source, value


sources, english, translated, everything = collections.defaultdict(collections.Counter), collections.Counter(), collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
files = sorted({path for root in ROOTS for path in glob.glob(root + '/**/*.loctable', recursive=True)})
for path in files:
    try: table = plistlib.load(open(path, 'rb'))
    except Exception: continue
    base = table.get('en') or {}
    if not isinstance(base, dict): continue
    for lang in table:
        if lang == 'LocProvenance' or lang.startswith('en') or not isinstance(table[lang], dict): continue
        for source, value in pairs(table, lang, base):
            label = key(value)
            if not label or len(label) > 40 or '%' in value: continue
            everything[lang][value] += 1
            if not NEITHER.search(source): sources[label][source] += 1
            if source in RISKY: translated[label][lang] += 1

risky_count = lambda label: sum(n for source, n in sources[label].items() if RELATED.search(source))
total = lambda label: sum(sources[label].values())
labels = sorted(label for label in translated if risky_count(label) * 3 >= total(label))

# A single word also counts inside a longer label when most labels holding it are about the same things.
holding = collections.defaultdict(set)
for label in sources:
    for word in re.findall(r"[^\W\d_](?:[\w\u0300-\u036f\u0591-\u05c7\u064b-\u0652\u0900-\u097f'’-]*\w)?", label): holding[word].add(label)
share = lambda group: sum(1 for label in group if risky_count(label) * 2 >= total(label)) / max(1, len(group))
words, runs = [], []
for label in labels:
    if ' ' in label: continue
    if RUN.search(label):
        if len(label) >= 2:
            group = {other for other in sources if label in other}
            if share(group) >= 0.7: runs.append(label)
    elif len(label) >= 3 and share(holding[label] or {label}) >= 0.7: words.append(label)

here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, 'macos-names.mjs'), 'w') as out:
    out.write("// Written by macos-names.py from macOS's own translations. Do not edit: run the script again.\n")
    out.write(f'export const MACOS_LABELS = {json.dumps("|".join(labels), ensure_ascii=False)};\n')
    out.write(f'export const MACOS_WORDS = {json.dumps("|".join(words), ensure_ascii=False)};\n')
    out.write(f'export const MACOS_RUNS = {json.dumps("|".join(runs), ensure_ascii=False)};\n')
if '--names' in sys.argv:
    json.dump({lang: dict(count) for lang, count in everything.items()}, open(sys.argv[sys.argv.index('--names') + 1], 'w'), ensure_ascii=False)
dropped = sorted(label for label in translated if label not in set(labels))
print(f'{len(files)} files, {len(everything)} languages, {len(labels)} labels, {len(words)} words, {len(runs)} runs; {len(dropped)} left out because they mostly mean something else')
if '--dropped' in sys.argv:
    for label in dropped: print(label, f'{risky_count(label)} of {total(label)}', sources[label].most_common(3))
