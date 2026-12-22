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
    private static let topKey = "topChannelID"
    private static let topNameKey = "topChannelName"
    /// Set once the top-channel setting exists on this device (households, 2026-12-22).
    private static let migratedKey = "topChannel.v1"

    /// The one store every screen uses (not looked up in the environment, which the Mac's sidebar layout lost).
    static let shared = FavoritesStore()

    /// Your Food Lab: the owner's top channel from before households.
    static let foodLabID = "UCe2JAC5FUfbxLCfAvBWmNJA"

    /// The household's top channel: first in Search and the Top 10, with its own chip on Tonight. Nil: none picked.
    /// Synced to the household's other devices like favorites.
    static var topChannelID: String? { shared.top }

    private(set) var ids: Set<String>
    private(set) var top: String?
    private(set) var topName: String?
    private let defaults: UserDefaults
    @ObservationIgnored private var syncObserver: NSObjectProtocol?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let saved = defaults.stringArray(forKey: Self.key)
        if !defaults.bool(forKey: Self.migratedKey) {
            // Devices from before households keep Your Food Lab as the top channel; a new install starts with
            // none (an invited household picks its own, or gets the household's from sync).
            if saved != nil, defaults.string(forKey: Self.topKey) == nil {
                defaults.set(Self.foodLabID, forKey: Self.topKey)
                defaults.set("Your Food Lab", forKey: Self.topNameKey)
            }
            defaults.set(true, forKey: Self.migratedKey)
        }
        // A new household starts with no favorites (owner, 2026-12-22): they star their own.
        ids = Set(saved ?? [])
        if saved == nil { defaults.set([String](), forKey: Self.key) }
        let current = Self.readTop(defaults)
        top = current.0
        topName = current.1
        // The other device changed them: read them again.
        syncObserver = NotificationCenter.default.addObserver(forName: .fooooodSettingsSynced, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                if let saved = self.defaults.stringArray(forKey: Self.key) { self.ids = Set(saved) }
                let current = Self.readTop(self.defaults)
                self.top = current.0
                self.topName = current.1
            }
        }
    }

    private static func readTop(_ defaults: UserDefaults) -> (String?, String?) {
        guard let id = defaults.string(forKey: topKey), !id.isEmpty else { return (nil, nil) }
        let name = defaults.string(forKey: topNameKey)
        return (id, name?.isEmpty == false ? name : nil)
    }

    func contains(_ channelID: String) -> Bool { ids.contains(channelID) }

    func toggle(_ channelID: String) {
        if ids.contains(channelID) { ids.remove(channelID) } else { ids.insert(channelID) }
        defaults.set(ids.sorted(), forKey: Self.key)
    }

    /// Pick the top channel (nil: none). Stored as "" for none so the choice syncs too.
    func setTop(_ channelID: String?, name: String?) {
        top = channelID
        topName = channelID == nil ? nil : name
        defaults.set(channelID ?? "", forKey: Self.topKey)
        defaults.set(topName ?? "", forKey: Self.topNameKey)
    }

    /// Stable value for reloading when favorites change, and for the API query.
    var sortedIDs: [String] { ids.sorted() }
}
