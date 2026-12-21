//
//  Favorites.swift
//  Foooood
//
//  Favorite channels. Their videos always sit at the top of Tonight.
//  Stored on this device (UserDefaults); Foooood's own sync (SyncEngine) carries them to the other device.
//

import Foundation
import Observation

@Observable
final class FavoritesStore {
    private static let key = "favoriteChannelIDs"

    /// Search always shows this channel's best match first (Your Food Lab).
    /// The one store every screen uses (not looked up in the environment, which the Mac's sidebar layout lost).
    static let shared = FavoritesStore()

    static let topChannelID = "UCe2JAC5FUfbxLCfAvBWmNJA"

    /// Starting favorites, used only the first time the app runs.
    static let defaultIDs: [String] = [
        "UCe2JAC5FUfbxLCfAvBWmNJA", // Your Food Lab
        "UCmoX4QULJ9MB00xW4coMiOw", // Sanjeev Kapoor Khazana
        "UCEHCDn_BBnk3uTK1M64ptyw", // Chef Ranveer Brar
    ]

    private(set) var ids: Set<String>
    private let defaults: UserDefaults
    @ObservationIgnored private var syncObserver: NSObjectProtocol?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let saved = defaults.stringArray(forKey: Self.key) {
            ids = Set(saved)
        } else {
            ids = Set(Self.defaultIDs)
            defaults.set(Self.defaultIDs, forKey: Self.key)
        }
        // The other device changed them: read them again.
        syncObserver = NotificationCenter.default.addObserver(forName: .fooooodSettingsSynced, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, let saved = self.defaults.stringArray(forKey: Self.key) else { return }
                self.ids = Set(saved)
            }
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
