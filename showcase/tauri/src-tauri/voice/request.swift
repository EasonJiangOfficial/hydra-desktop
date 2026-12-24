import Foundation
import NaturalLanguage

/// Are these words a request already, by their grammar alone? Asked when the voice rests, before an unfinished sentence may go to a cloud model.
/// "Purple monkey dishwasher" is none, and "…is my password" can still follow. No verb or question at its start, a word that nothing in the
/// sentence holds, a language Apple can't read on this Mac, or any doubt: no, and the sentence waits for its end.
enum Request {
    private struct Word { let text: String, tag: NLTag?, named: Bool, day: Bool, sure: Bool }
    private static let small: Set<NLTag> = [.determiner, .pronoun, .preposition, .particle]
    private static let days = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue)
    private static let mostHeld = 2

    /// speech: the language they speak to Hydra, when it is known.
    static func made(_ text: String, speech: String? = nil) -> Bool {
        guard let language = language(of: text, speech: speech) else { return false }
        let words = read(text, language), core = Array(words.drop { TurnEnd.polite($0.text) })
        guard core.count >= 2, words.allSatisfy({ $0.tag != nil && $0.tag != .otherWord || $0.named }) else { return false }
        // Only the small words tell a sentence from a row of words: "Evolve stand", "Drip recall".
        guard core.dropFirst().contains(where: { $0.named || $0.day || $0.sure && $0.tag.map(small.contains) == true }) else { return false }
        let question = asks(words) || asks(core)
        return (question || orders(core, language)) && held(Array(core.dropFirst()), room: question ? 1 : 0)
    }

    private static func language(of text: String, speech: String?) -> NLLanguage? {
        let reader = NLLanguageRecognizer()
        reader.processString(text)
        let sure = reader.languageHypotheses(withMaximum: 1).first.flatMap { $0.value >= 0.8 ? $0.key : nil }
        let known = speech.flatMap { Locale(identifier: $0).language.languageCode?.identifier }.map { NLLanguage(rawValue: $0) }
        guard let language = sure ?? known, NLTagger.availableTagSchemes(for: .word, language: language).contains(.lexicalClass) else { return nil }
        return language
    }

    private static func read(_ text: String, _ language: NLLanguage) -> [Word] {
        let tagger = NLTagger(tagSchemes: [.lexicalClass]), all = text.startIndex..<text.endIndex
        tagger.string = text
        tagger.setLanguage(language, range: all)
        let dates = days?.matches(in: text, range: NSRange(all, in: text)).compactMap { Range($0.range, in: text) } ?? []
        var words: [Word] = []
        tagger.enumerateTags(in: all, unit: .word, scheme: .lexicalClass, options: [.omitWhitespace, .omitPunctuation]) { tag, range in
            let word = String(text[range])
            let chance = tagger.tagHypotheses(at: range.lowerBound, unit: .word, scheme: .lexicalClass, maximumCount: 1).0.values.first ?? 0
            words.append(Word(text: word, tag: tag, named: !words.isEmpty && word.first?.isUppercase == true, day: dates.contains { $0.overlaps(range) }, sure: chance >= 0.8))
            return true
        }
        return words
    }

    /// "What time is it", "Is it raining", "Did Ana reply".
    private static func asks(_ words: [Word]) -> Bool {
        guard let first = words.first, TurnEnd.asks(first.text) else { return false }
        if first.tag == .verb { return words.count > 2 && (words[1].tag == .determiner || words[1].tag == .pronoun || words[1].named) }
        return words.dropFirst().prefix(3).contains { $0.tag == .verb }
    }

    /// It begins with a verb: "Play some jazz". Standing alone in front, "close" and "scroll" read as other words, so there "please" and the small word behind it decide.
    private static func orders(_ words: [Word], _ language: NLLanguage) -> Bool {
        guard let first = words.first, words.count > 1 else { return false }
        if first.tag == .verb { return true }
        guard language == .english, let next = words[1].tag, small.contains(next) else { return false }
        let please = read("Please " + words.map(\.text).joined(separator: " "), language)
        return please.count > 1 && please[1].tag == .verb
    }

    /// Each thing in it is a name or a day, or has a small word of its own: "the window", "my last email". One that has not can be anything.
    private static func held(_ words: [Word], room given: Int) -> Bool {
        var room = given, thing = false // "What color is it": a question word holds one
        for word in words {
            if word.named || word.day { room = 0; thing = false; continue }
            switch word.tag {
            case .determiner?, .number?: room = word.sure ? mostHeld : 0; thing = false
            case .noun?, .adjective?:
                if room == 0 || thing && word.tag == .adjective { return false }
                room -= 1
                thing = word.tag == .noun
            case .adverb?, .pronoun?, .preposition?, .particle?, .verb?, .conjunction?: room = 0; thing = false
            default: return false
            }
        }
        return true
    }
}
