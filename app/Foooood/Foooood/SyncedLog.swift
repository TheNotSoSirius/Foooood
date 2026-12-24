//
//  SyncedLog.swift
//  Foooood
//
//  The spending log and the used/tossed log are kept as JSON and combined between devices (SyncEngine). Sync compares
//  bytes, so the same entries must always give the same bytes: JSONEncoder picks a new field order each time the app
//  starts, and two open devices would otherwise keep sending each other the same log.
//

import Foundation

enum SyncedLog {
    /// Always the same bytes for the same entries in the same order.
    static func encode(_ entries: some Encodable) -> Data? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try? encoder.encode(entries)
    }

    /// Both devices' entries, each once, oldest first (`id` also settles the order of entries from the same moment).
    /// When the other device already has everything, its copy is kept exactly as it came, so there's nothing to send back.
    static func merge<Entry: Codable>(local: Data?, remote: Data, id: (Entry) -> String, date: (Entry) -> Date,
                                      keep: (Entry) -> Bool = { _ in true }) -> Data {
        func read(_ data: Data?) -> [Entry]? { data.flatMap { try? JSONDecoder().decode([Entry].self, from: $0) } }
        let theirs = read(remote)
        var byID: [String: Entry] = [:]
        for e in (read(local) ?? []) + (theirs ?? []) where keep(e) { byID[id(e)] = e }
        if let theirs, theirs.count == byID.count, theirs.allSatisfy({ byID[id($0)] != nil }) { return remote }
        let merged = byID.sorted { (date($0.value), $0.key) < (date($1.value), $1.key) }.map(\.value)
        return encode(merged) ?? remote
    }
}
