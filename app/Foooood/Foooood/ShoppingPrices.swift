//
//  ShoppingPrices.swift
//  Foooood
//
//  Phase 3 / S2: which store products match each list item, and what they cost.
//  The server finds products whose names mention the item, has Claude decide once which ones really are it
//  ("potato" → russet potatoes, not potato chips), and remembers. "Not This" / "Yes, This" here overrides Claude.
//

import SwiftUI

struct MatchRequestItem: Encodable, Sendable {
    let key: String
    let name: String
}

struct MatchResponse: Decodable, Sendable {
    let items: [ItemMatches]
    let judged: Int
    let capped: Bool
}

struct ItemMatches: Decodable, Hashable, Sendable {
    let key: String
    /// Products that are the item, cheapest first.
    let matches: [StoreMatch]
    /// Name matches not checked yet (the server's daily limit for checking was reached).
    let maybe: [StoreMatch]
}

struct StoreMatch: Decodable, Hashable, Identifiable, Sendable {
    let candKey: String
    let storeId: String
    let storeName: String
    let name: String
    let sizeText: String?
    let price: Double
    let unitPrice: Double?
    let unitBasis: String?
    /// shelf (store's site), flyer (this week's ad) or receipt (what you paid)
    let source: String
    /// Deals: the price buys this many ("3 for $1").
    let quantity: Double
    /// Deals: lb, each, bunch, pack…
    let per: String?
    /// Deals: "with Jewel-Osco for U", "when you buy 4"…
    let note: String?
    let validTo: String?
    let observedAt: String
    /// For a deal covering several products, the one that is the item ("Seedless Cucumbers").
    let focus: String?
    /// Shopping tab (catalog) only: vegetables | fruits | herbs | produce (a produce deal) | other.
    var section: String? = nil
    /// Catalog only: the price before a sale, when the store shows one.
    var regularPrice: Double? = nil
    /// Catalog only: the product's page at the store.
    var url: String? = nil
    /// Catalog only: an organic product.
    var organic: Bool? = nil
    /// Catalog only: the product's photo from the store's listing.
    var imageUrl: String? = nil

    var id: String { candKey }

    /// "$3.49", "3 for $1", "$0.59/lb", "$1 for 4 lb"
    var priceText: String {
        let money = Self.money(price)
        let q = quantity.formatted(.number.precision(.fractionLength(0...2)))
        if quantity != 1 {
            if per == "lb" || per == "kg" { return "\(money) for \(q) \(per!)" }
            return "\(q) for \(money)"
        }
        if per == "lb" || per == "kg" { return "\(money)/\(per!)" }
        return money
    }

    /// "$1.54/kg" for comparing sizes; "$0.33 each" for multi-buys.
    var unitText: String? {
        guard let unitPrice, let unitBasis else { return nil }
        switch unitBasis {
        case "kg", "l": return "\(Self.money(unitPrice))/\(unitBasis)"
        case "each" where quantity != 1: return "\(Self.money(unitPrice)) each"
        default: return nil
        }
    }

    /// "Shelf price", "Ad until Dec 24", "Your receipt"
    var sourceText: String {
        switch source {
        case "flyer":
            if let validTo, let day = Self.dayParser.date(from: validTo) {
                return "Ad until \(day.formatted(.dateTime.month(.abbreviated).day()))"
            }
            return "Weekly ad"
        case "receipt": return "Your receipt"
        default: return "Shelf price"
        }
    }

    static func money(_ value: Double) -> String {
        value.formatted(.currency(code: "USD"))
    }

    private static let dayParser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
}

/// The list's last prices, kept while the app runs: the List screen is rebuilt every time you come back from At Home or
/// Staples, and used to ask the server again each time.
enum ListPrices {
    private(set) static var byKey: [String: ItemMatches] = [:]
    private static var asked: Set<String> = []
    private static var loadedAt = Date.distantPast

    /// Whether these items were all looked up in the last 10 minutes.
    static func isFresh(for keys: [String]) -> Bool {
        loadedAt > .now.addingTimeInterval(-600) && asked.isSuperset(of: keys)
    }

    static func save(_ items: [ItemMatches], asked keys: [String]) {
        byKey = Dictionary(items.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        asked = Set(keys)
        loadedAt = .now
    }
}

/// Under a list item: the cheapest matching product at each store, cheapest store first (in green).
///   Aldi · $3.49 · 5 lb · $1.54/kg
///   Jewel-Osco · $3.99 · 3 lb · $2.93/kg · ad
struct BestPriceLine: View {
    let matches: ItemMatches?

    /// First match per store; the server already sorts by unit price, so that's each store's cheapest.
    private var perStore: [StoreMatch] {
        var seen = Set<String>()
        return (matches?.matches ?? []).filter { seen.insert($0.storeId).inserted }
    }

    var body: some View {
        let stores = perStore
        if !stores.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(stores.enumerated()), id: \.element.id) { index, match in
                    StorePriceLine(match: match, best: index == 0 && stores.count > 1)
                }
            }
            .accessibilityElement(children: .combine)
        } else if let matches, !matches.maybe.isEmpty {
            Text("\(matches.maybe.count) possible match\(matches.maybe.count == 1 ? "" : "es"), not checked yet")
                .font(.caption)
                .foregroundStyle(.secondary)
        } else if matches != nil {
            Text("No price yet")
                .font(.caption)
                .foregroundStyle(.tertiary)
        }
    }
}

private struct StorePriceLine: View {
    let match: StoreMatch
    let best: Bool

    private var tag: String? {
        switch match.source {
        case "flyer": "ad"
        case "receipt": "receipt"
        default: nil
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            StoreBadge(storeId: match.storeId, name: match.storeName)
            Text(([match.priceText, match.sizeText, match.unitText, tag].compactMap { $0 }).joined(separator: " · "))
                .fontWeight(best ? .semibold : .regular)
                .lineLimit(1)
            if match.note != nil {
                Image(systemName: "info.circle")
                    .imageScale(.small)
                    .accessibilityLabel("Conditions apply")
            }
        }
        .font(.caption.monospacedDigit())
        .foregroundStyle(best ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.secondary))
    }
}

/// Every product that matches one item, by store, with "Not This" / "Yes, This".
struct ItemPricesView: View {
    let name: String
    let matches: ItemMatches?
    let feedback: (_ candKey: String, _ verdict: String) async -> Void

    private var byStore: [(store: String, items: [StoreMatch])] {
        let groups = Dictionary(grouping: matches?.matches ?? [], by: \.storeName)
        // Stores in order of their cheapest match.
        return groups.map { (store: $0.key, items: $0.value) }
            .sorted { ($0.items.first.map(Self.cost) ?? .infinity) < ($1.items.first.map(Self.cost) ?? .infinity) }
    }

    private static func cost(_ m: StoreMatch) -> Double { m.unitPrice ?? m.price / max(m.quantity, 1) }

    var body: some View {
        List {
            if let matches, matches.matches.isEmpty, matches.maybe.isEmpty {
                ContentUnavailableView {
                    Label("No prices yet", systemImage: "tag")
                } description: {
                    Text("The next store run searches for \(name). Weekly ads and, soon, your receipts add prices too.")
                }
            }
            ForEach(byStore, id: \.store) { group in
                Section {
                    // The store's badge as the section's first row, not a section header: as a header the first
                    // one sat oddly under the window's toolbar on the Mac, with a gap below it (2026-12-22).
                    StoreBadge(storeId: group.items.first?.storeId ?? "", name: group.store, prominent: true)
                        .padding(.top, 6)
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                    ForEach(group.items) { match in
                        MatchRow(match: match)
                            .swipeActions(edge: .trailing) {
                                Button("Not This", systemImage: "hand.thumbsdown") {
                                    Task { await feedback(match.candKey, "no") }
                                }
                                .tint(.red)
                            }
                            .contextMenu {
                                Button("Not This", systemImage: "hand.thumbsdown") {
                                    Task { await feedback(match.candKey, "no") }
                                }
                            }
                    }
                }
            }
            if let maybe = matches?.maybe, !maybe.isEmpty {
                Section {
                    ForEach(maybe) { match in
                        MatchRow(match: match)
                            .swipeActions(edge: .leading) {
                                Button("Yes, This", systemImage: "hand.thumbsup") {
                                    Task { await feedback(match.candKey, "yes") }
                                }
                                .tint(.green)
                            }
                            .swipeActions(edge: .trailing) {
                                Button("Not This", systemImage: "hand.thumbsdown") {
                                    Task { await feedback(match.candKey, "no") }
                                }
                                .tint(.red)
                            }
                    }
                } header: {
                    Text("Possible matches")
                } footer: {
                    Text("Not checked yet. Swipe right if it's \(name), left if not.")
                }
            }
            if let matches, !matches.matches.isEmpty {
                Section {
                    Text("Swipe left on anything that isn't \(name). It won't be suggested again.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .themedList()
        #if os(macOS)
        // The Mac has no title text in its bar (the logo sits there): the item's name stays put above the prices.
        .frozenTop {
            Text(name.capitalized(with: .current))
                .dishTitle(.title2)
        }
        #endif
        .sectionTitle(name.capitalized(with: .current))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }
}

private struct MatchRow: View {
    let match: StoreMatch

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                Text(match.focus ?? match.name)
                    .lineLimit(3)
                Spacer(minLength: 8)
                Text(match.priceText)
                    .font(.body.monospacedDigit())
                    .fontWeight(.semibold)
            }
            if match.focus != nil {
                // The ad tile covers several products at this price.
                Text("Same deal: \(match.name)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            Text(([match.sizeText, match.unitText, match.sourceText].compactMap { $0 }).joined(separator: " · "))
            .font(.caption)
            .foregroundStyle(.secondary)
            if let note = match.note {
                Label(note, systemImage: "info.circle")
                    .font(.caption)
                    .foregroundStyle(Theme.saffron)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
