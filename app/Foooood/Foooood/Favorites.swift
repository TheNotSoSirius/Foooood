//
//  Favorites.swift
//  Foooood
//
//  Favorite channels. Their videos always sit at the top of Tonight.
//  Stored on this device (UserDefaults). Syncing between iPhone and Mac needs iCloud,
//  which waits until the owner joins the Apple Developer Program.
//

import Foundation
import Observation

@Observable
final class FavoritesStore {
    private static let key = "favoriteChannelIDs"

    /// Search always shows this channel's best match first (Your Food Lab).
    static let topChannelID = "UCe2JAC5FUfbxLCfAvBWmNJA"

    /// Starting favorites, used only the first time the app runs.
    static let defaultIDs: [String] = [
        "UCe2JAC5FUfbxLCfAvBWmNJA", // Your Food Lab
        "UCmoX4QULJ9MB00xW4coMiOw", // Sanjeev Kapoor Khazana
        "UCEHCDn_BBnk3uTK1M64ptyw", // Chef Ranveer Brar
    ]

    private(set) var ids: Set<String>
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let saved = defaults.stringArray(forKey: Self.key) {
            ids = Set(saved)
        } else {
            ids = Set(Self.defaultIDs)
            defaults.set(Self.defaultIDs, forKey: Self.key)
        }
    }

    func contains(_ channelID: String) -> Bool { ids.contains(channelID) }

    func toggle(_ channelID: String) {
        if ids.contains(channelID) { ids.remove(channelID) } else { ids.insert(channelID) }
        defaults.set(ids.sorted(), forKey: Self.key)
    }

    /// Stable value for reloading when favorites change, and for the API query.
    var sortedIDs: [String] { ids.sorted() }
}
