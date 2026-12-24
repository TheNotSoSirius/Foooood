//
//  Money.swift
//  Foooood
//
//  Phase 4 / Round 3: what groceries cost this month, and price drops worth knowing about.
//  - SpendLog: checking an item off records its best known price (an estimate); a receipt replaces estimates
//    with what was really paid. "Saved" = how much below the average store's unit price the bought one was.
//  - PriceWatch: once a day (on open, and in the background on iPhone when iOS allows) checks the items you
//    buy against this week's deals and sends a notification when one is clearly cheaper than its shelf price.
//

import Foundation
import SwiftData
import UserNotifications
#if os(iOS)
import BackgroundTasks
#endif

// MARK: Spending

enum SpendLog {
    struct Entry: Codable, Identifiable, Hashable {
        var id = UUID()
        let date: Date
        let key: String
        let name: String
        let store: String?
        let amount: Double
        /// Below the average store price for the same thing (estimates only).
        let saved: Double?
        let fromReceipt: Bool
        /// The same for every line of one receipt. nil: an estimate, or a receipt read before 2026-12-24.
        var receiptID: UUID? = nil
    }

    private static let defaultsKey = "spendLog"
    private static let removedKey = "spendRemoved"

    /// Entries taken out: id → when (seconds). A mark, not just a delete: the log is combined between devices, so a
    /// deleted entry would come back from the other one and be counted twice.
    private static var removed: [String: Int] {
        (UserDefaults.standard.dictionary(forKey: removedKey) ?? [:]).compactMapValues { ($0 as? NSNumber)?.intValue }
    }

    private static func recent(_ marks: [String: Int]) -> [String: Int] {
        let cut = Int(Date.now.timeIntervalSince1970) - 430 * 86_400 // a month longer than the entries themselves are kept
        return marks.filter { $0.value > cut }
    }

    /// Both devices' marks.
    static func mergeRemoved(_ remote: [String: Any]) -> [String: Int] {
        recent(removed.merging(remote.compactMapValues { ($0 as? NSNumber)?.intValue }) { max($0, $1) })
    }

    private static func remove(_ gone: [Entry]) {
        guard !gone.isEmpty else { return }
        let now = Int(Date.now.timeIntervalSince1970)
        let marks = Dictionary(gone.map { ($0.id.uuidString, now) }) { a, _ in a }
        UserDefaults.standard.set(recent(removed.merging(marks) { max($0, $1) }), forKey: removedKey)
    }

    static var entries: [Entry] {
        guard let data = UserDefaults.standard.data(forKey: defaultsKey) else { return [] }
        let gone = removed
        return ((try? JSONDecoder().decode([Entry].self, from: data)) ?? []).filter { gone[$0.id.uuidString] == nil }
    }

    private static func store(_ all: [Entry]) {
        // About a year of shopping is plenty.
        let kept = all.filter { $0.date > .now.addingTimeInterval(-400 * 86_400) }
        if let data = SyncedLog.encode(kept) { UserDefaults.standard.set(data, forKey: defaultsKey) }
    }

    /// Checked off on the list: the cheapest matching product's price, if we know one.
    static func recordEstimate(key: String, name: String, matches: ItemMatches?) {
        guard let best = matches?.matches.first else { return }
        let paid = best.price / max(best.quantity, 1)
        // Savings only when several stores price it by the same unit (kg, l or each).
        var saved: Double?
        if let unit = best.unitPrice, let basis = best.unitBasis {
            var perStore: [String: Double] = [:]
            for m in matches?.matches ?? [] where m.unitBasis == basis {
                if let u = m.unitPrice { perStore[m.storeId] = min(perStore[m.storeId] ?? .infinity, u) }
            }
            if perStore.count >= 2 {
                let average = perStore.values.reduce(0, +) / Double(perStore.count)
                if average > unit { saved = paid * (average - unit) / unit }
            }
        }
        var all = entries
        all.append(Entry(date: .now, key: key, name: name, store: best.storeName, amount: paid, saved: saved, fromReceipt: false))
        store(all)
    }

    /// Unchecked by mistake: drop today's estimate for it.
    static func removeEstimate(key: String) {
        let today = Calendar.current.startOfDay(for: .now)
        if let entry = entries.last(where: { $0.key == key && !$0.fromReceipt && $0.date >= today }) { remove([entry]) }
        store(entries)
    }

    /// A receipt: what was really paid. Estimates for the same items within 3 days of it are replaced, and so is the
    /// same receipt read before.
    static func recordReceipt(store storeName: String, date: Date, items: [ReceiptResponse.Item]) {
        let id = UUID()
        let new = items.map {
            Entry(date: date, key: ShoppingKey.make($0.key), name: $0.name, store: storeName, amount: $0.price, saved: nil, fromReceipt: true, receiptID: id)
        }
        let old = entries
        let replaced = old.filter { e in
            !e.fromReceipt && abs(e.date.timeIntervalSince(date)) < 3 * 86_400 && new.contains { IngredientMatch.same($0.key, e.key) }
        }
        remove(replaced + sameReceipt(as: new, in: old))
        store(entries + new)
    }

    /// A receipt from that store and day with mostly the same lines (another photo can be read slightly differently).
    private static func sameReceipt(as new: [Entry], in old: [Entry]) -> [Entry] {
        guard let first = new.first else { return [] }
        let candidates = old.filter { $0.fromReceipt && $0.store == first.store && Calendar.current.isDate($0.date, inSameDayAs: first.date) }
        return Dictionary(grouping: candidates, by: \.receiptID).values.filter { lines in
            // With only a few lines, the same prices can be chance: then the items must match too.
            let few = max(lines.count, new.count) < 5
            var left = lines
            let shared = new.filter { line in
                guard let i = left.firstIndex(where: { abs($0.amount - line.amount) < 0.005 && (!few || $0.key == line.key) }) else { return false }
                left.remove(at: i)
                return true
            }.count
            return Double(shared) >= 0.7 * Double(max(lines.count, new.count))
        }.flatMap { $0 }
    }

    struct Month {
        let total: Double
        let saved: Double
        let byStore: [(store: String, amount: Double)]
        let entries: [Entry]
        let lastMonthTotal: Double
    }

    static func month(containing day: Date = .now) -> Month {
        let calendar = Calendar.current
        let all = entries
        let this = all.filter { calendar.isDate($0.date, equalTo: day, toGranularity: .month) }.sorted { $0.date > $1.date }
        let previous = calendar.date(byAdding: .month, value: -1, to: day) ?? day
        let last = all.filter { calendar.isDate($0.date, equalTo: previous, toGranularity: .month) }
        let stores = Dictionary(grouping: this) { $0.store ?? "Other" }
            .map { (store: $0.key, amount: $0.value.reduce(0) { $0 + $1.amount }) }
            .sorted { $0.amount > $1.amount }
        return Month(total: this.reduce(0) { $0 + $1.amount }, saved: this.reduce(0) { $0 + ($1.saved ?? 0) },
                     byStore: stores, entries: this, lastMonthTotal: last.reduce(0) { $0 + $1.amount })
    }
}

// MARK: Price drops

enum PriceWatch {
    static let taskID = "price-check"
    private static let lastCheckKey = "priceWatchLastCheck"
    private static let alertedKey = "priceWatchAlerted"

    /// The items worth watching: the list, what's At Home, and what was bought or used in the last 60 days.
    static func watchedItems(_ context: ModelContext) -> [MatchRequestItem] {
        var names: [String: String] = [:]
        for item in (try? context.fetch(FetchDescriptor<ShoppingItem>())) ?? [] where !item.bought { names[item.key] = item.name }
        for item in (try? context.fetch(FetchDescriptor<InventoryItem>())) ?? [] { names[item.key] = names[item.key] ?? item.name }
        let since = Date.now.addingTimeInterval(-60 * 86_400)
        for e in PantryLog.entries where e.date > since { names[e.key] = names[e.key] ?? e.name }
        for e in SpendLog.entries where e.date > since { names[e.key] = names[e.key] ?? e.name }
        return names.sorted { $0.key < $1.key }.prefix(40).map { MatchRequestItem(key: $0.key, name: $0.value) }
    }

    /// At most once every 20 hours.
    static func checkIfDue(api: APIClient, context: ModelContext) async {
        let last = UserDefaults.standard.object(forKey: lastCheckKey) as? Date ?? .distantPast
        guard last < .now.addingTimeInterval(-20 * 3600) else { return }
        await check(api: api, items: watchedItems(context))
    }

    static func check(api: APIClient, items: [MatchRequestItem]) async {
        guard !items.isEmpty, let response = try? await api.match(items) else { return }
        UserDefaults.standard.set(Date.now, forKey: lastCheckKey)
        var alerted = Set(UserDefaults.standard.stringArray(forKey: alertedKey) ?? [])
        let names = Dictionary(items.map { ($0.key, $0.name) }, uniquingKeysWith: { a, _ in a })
        var drops: [String] = []
        for item in response.items {
            guard let drop = biggestDrop(item), !alerted.contains(drop.deal.candKey) else { continue }
            alerted.insert(drop.deal.candKey)
            let name = (names[item.key] ?? item.key).capitalized(with: .current)
            drops.append("\(name) \(drop.deal.priceText) at \(drop.deal.storeName) (usually \(drop.usual))")
        }
        UserDefaults.standard.set(Array(alerted.suffix(500)), forKey: alertedKey)
        guard !drops.isEmpty else { return }
        let content = UNMutableNotificationContent()
        content.title = drops.count == 1 ? "Price drop this week" : "\(drops.count) price drops this week"
        content.body = drops.prefix(3).joined(separator: "; ") + (drops.count > 3 ? "; and more." : ".")
        content.sound = .default
        let request = UNNotificationRequest(identifier: "price-drop-\(Int(Date.now.timeIntervalSince1970))", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }

    /// A deal at least 10% below the cheapest shelf (or receipt) price for the same thing, compared per kg / l /
    /// each when both have one, otherwise per pack.
    private static func biggestDrop(_ item: ItemMatches) -> (deal: StoreMatch, usual: String)? {
        let shelf = item.matches.filter { $0.source != "flyer" }
        var best: (deal: StoreMatch, ratio: Double, usual: String)?
        for deal in item.matches where deal.source == "flyer" {
            let ratio: Double
            let usual: String
            if let unit = deal.unitPrice, let basis = deal.unitBasis,
               let base = shelf.filter({ $0.unitBasis == basis }).compactMap(\.unitPrice).min() {
                ratio = unit / base
                usual = StoreMatch.money(base) + "/" + basis
            } else if let base = shelf.filter({ $0.unitBasis == nil }).map({ $0.price / max($0.quantity, 1) }).min() {
                ratio = (deal.price / max(deal.quantity, 1)) / base
                usual = StoreMatch.money(base)
            } else { continue }
            if ratio <= 0.9, ratio < (best?.ratio ?? 1) { best = (deal, ratio, usual) }
        }
        return best.map { ($0.deal, $0.usual) }
    }

    #if os(iOS)
    /// iOS woke the app in the background: check, then ask for the next turn.
    static func backgroundRun(container: ModelContainer) async {
        scheduleBackgroundCheck()
        await check(api: APIClient(), items: watchedItems(ModelContext(container)))
    }

    /// Ask iOS to run the check again in about 12 hours (it decides when, based on how the app is used).
    static func scheduleBackgroundCheck() {
        let request = BGAppRefreshTaskRequest(identifier: taskID)
        request.earliestBeginDate = .now.addingTimeInterval(12 * 3600)
        try? BGTaskScheduler.shared.submit(request)
    }
    #endif
}
