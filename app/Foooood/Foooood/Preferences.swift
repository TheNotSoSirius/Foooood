//
//  Preferences.swift
//  Foooood
//
//  The owner's food preferences, stored on this device and sent with each Tonight/Search request.
//

import Foundation
import Observation

@Observable
final class PreferencesStore {
    /// The one store every screen uses directly (the Mac sidebar layout lost environment values on switching).
    static let shared = PreferencesStore()

    /// Regional styles to choose from (matches how Claude labels recipes).
    static let allRegions = [
        "Punjabi", "South Indian", "Gujarati", "Maharashtrian", "Bengali",
        "Rajasthani", "Kashmiri", "Hyderabadi", "Sindhi", "Indo-Chinese",
    ]
    /// Weeknight time limit choices, in minutes. 0 = no limit.
    static let timeChoices = [0, 30, 45, 60, 90]

    private enum Key {
        static let maxMinutes = "prefs.maxMinutes"
        static let dislikes = "prefs.dislikes"
        static let regions = "prefs.regions"
    }

    private(set) var maxMinutes: Int
    private(set) var dislikes: [String]
    private(set) var regions: Set<String>
    private let defaults: UserDefaults
    @ObservationIgnored private var syncObserver: NSObjectProtocol?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        maxMinutes = defaults.integer(forKey: Key.maxMinutes)
        dislikes = defaults.stringArray(forKey: Key.dislikes) ?? []
        regions = Set(defaults.stringArray(forKey: Key.regions) ?? [])
        // The other device changed them: read them again.
        syncObserver = NotificationCenter.default.addObserver(forName: .fooooodSettingsSynced, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.reload() }
        }
    }

    func reload() {
        maxMinutes = defaults.integer(forKey: Key.maxMinutes)
        dislikes = defaults.stringArray(forKey: Key.dislikes) ?? []
        regions = Set(defaults.stringArray(forKey: Key.regions) ?? [])
    }

    func setMaxMinutes(_ minutes: Int) {
        maxMinutes = minutes
        defaults.set(minutes, forKey: Key.maxMinutes)
    }

    /// Adds an ingredient to "never show me". Returns false if it was empty or already there.
    @discardableResult
    func addDislike(_ raw: String) -> Bool {
        let word = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard word.count >= 2, word.count <= 40, !dislikes.contains(word) else { return false }
        dislikes.append(word)
        defaults.set(dislikes, forKey: Key.dislikes)
        return true
    }

    func removeDislikes(at offsets: IndexSet) {
        // Plain Swift (remove(atOffsets:) lives in SwiftUI, which this model file doesn't import).
        dislikes = dislikes.enumerated().filter { !offsets.contains($0.offset) }.map(\.element)
        defaults.set(dislikes, forKey: Key.dislikes)
    }

    func removeDislike(_ word: String) {
        dislikes.removeAll { $0 == word }
        defaults.set(dislikes, forKey: Key.dislikes)
    }

    func toggleRegion(_ region: String) {
        if regions.contains(region) { regions.remove(region) } else { regions.insert(region) }
        defaults.set(regions.sorted(), forKey: Key.regions)
    }

    /// Query items for the API (see backend src/prefs.ts).
    var queryItems: [URLQueryItem] {
        var items: [URLQueryItem] = []
        if maxMinutes > 0 { items.append(URLQueryItem(name: "max_minutes", value: String(maxMinutes))) }
        if !dislikes.isEmpty { items.append(URLQueryItem(name: "dislike", value: dislikes.joined(separator: ","))) }
        if !regions.isEmpty { items.append(URLQueryItem(name: "regions", value: regions.sorted().joined(separator: ","))) }
        return items
    }

    /// Changes whenever a preference changes: used to reload Tonight.
    var signature: String { queryItems.map { "\($0.name)=\($0.value ?? "")" }.joined(separator: "&") }
}
