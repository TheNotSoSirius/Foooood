//
//  StaplesView.swift
//  Foooood
//
//  Kitchen › Staples: the things the kitchen always runs on (onions, ginger, atta, toor dal…). Each shows whether
//  it's At Home or already on the list, with one tap to put it on the list or mark it bought (At Home).
//  "Add Missing to List" adds every staple that's neither. Suggestions come from what's been bought or used
//  at least twice in the last 90 days. The list is a setting ("staples"), so it syncs to the other device.
//

import SwiftData
import SwiftUI

@Observable
final class StapleStore {
    static let shared = StapleStore()
    static let defaultsKey = "staples"

    /// Starting list, used only the first time; easy to change.
    static let starters = ["onion", "tomato", "potato", "ginger", "garlic", "green chili", "cilantro", "lemon",
                           "milk", "yogurt", "basmati rice", "atta", "toor dal"]

    private(set) var names: [String]
    @ObservationIgnored private var syncObserver: NSObjectProtocol?

    init() {
        if let saved = UserDefaults.standard.stringArray(forKey: Self.defaultsKey) {
            names = saved
        } else {
            names = Self.starters
            UserDefaults.standard.set(Self.starters, forKey: Self.defaultsKey)
        }
        // The other device changed them: read them again.
        syncObserver = NotificationCenter.default.addObserver(forName: .fooooodSettingsSynced, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, let saved = UserDefaults.standard.stringArray(forKey: Self.defaultsKey) else { return }
                self.names = saved
            }
        }
    }

    func contains(_ name: String) -> Bool {
        let key = IngredientMatch.shared(ShoppingKey.make(name))
        return names.contains { IngredientMatch.shared(ShoppingKey.make($0)) == key }
    }

    func add(_ raw: String) {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !name.isEmpty, !contains(name) else { return }
        names.append(name)
        save()
    }

    func remove(_ name: String) {
        names.removeAll { $0 == name }
        save()
    }

    func move(from source: IndexSet, to destination: Int) {
        names.move(fromOffsets: source, toOffset: destination)
        save()
    }

    private func save() { UserDefaults.standard.set(names, forKey: Self.defaultsKey) }
}

struct StaplesView: View {
    /// False while this screen sits hidden behind another Mac section; its toolbar then stays out of the window.
    @Environment(\.sectionActive) private var sectionActive
    @Environment(\.modelContext) private var context
    @Query private var inventory: [InventoryItem]
    @Query(filter: #Predicate<ShoppingItem> { !$0.bought }) private var listItems: [ShoppingItem]
    @State private var store = StapleStore.shared
    @State private var newStaple = ""
    @FocusState private var addFieldFocused: Bool
    @State private var addedCount: Int?
    /// Plain, by category, or a card per category.
    @AppStorage("staplesLayout") private var layout = KitchenLayout.initial("staplesByCategory")
    @State private var openCategory: OpenCategory?

    /// Changes when there may be something new to sort.
    private var categoryTaskID: [String] { layout.isGrouped ? store.names : [] }
    private var groups: [StoreSections.Group<String>] { StoreSections.shared.grouped(store.names, key: { ShoppingKey.make($0) }) }

    private enum Status {
        case atHome(InventoryItem)
        case onList
        case out
    }

    /// "baby potato" At Home counts for the staple "potato" ("sweet potato" doesn't).
    private func matches(_ a: String, _ b: String) -> Bool {
        IngredientMatch.same(a, b)
    }

    private func status(_ name: String) -> Status {
        let key = ShoppingKey.make(name)
        if let home = inventory.filter({ $0.remaining > 0 && matches($0.key, key) }).min(by: { $0.useBy < $1.useBy }) {
            return .atHome(home)
        }
        if listItems.contains(where: { !$0.haveIt && matches($0.key, key) }) { return .onList }
        return .out
    }

    private func isOut(_ s: Status) -> Bool {
        if case .out = s { return true }
        return false
    }

    private func isOnList(_ s: Status) -> Bool {
        if case .onList = s { return true }
        return false
    }

    private var missing: [String] {
        store.names.filter { isOut(status($0)) }
    }

    /// Bought or used at least twice in 90 days, and not a staple yet.
    private var suggestions: [String] {
        let since = Date.now.addingTimeInterval(-90 * 86_400)
        var counts: [String: Int] = [:]
        for e in SpendLog.entries where e.date > since { counts[e.key, default: 0] += 1 }
        for e in PantryLog.entries where e.date > since { counts[e.key, default: 0] += 1 }
        return counts.filter { $0.value >= 2 && !store.contains($0.key) }
            .sorted { $0.value > $1.value }.prefix(8).map(\.key)
    }

    var body: some View {
        AdaptiveNavigation {
            List {
                if layout == .cards {
                    if !store.names.isEmpty {
                        CategoryCardGrid(groups: groups, open: $openCategory, name: \.self, note: { names in
                            let out = names.filter { isOut(status($0)) }.count
                            return out > 0 ? "\(out) not at home" : nil
                        }, noteColor: Theme.saffron)
                    }
                } else if layout == .sections {
                    // No dragging here: the order is the store's, then your own order inside each category.
                    ForEach(groups) { group in
                        CollapsibleSection(id: "staples.\(group.id)", title: group.title, count: group.items.count, symbol: group.symbol) {
                            ForEach(group.items, id: \.self) { row($0) }
                        }
                    }
                } else {
                    CollapsibleSection(id: "staples.all", title: "Staples", count: store.names.count) {
                        ForEach(store.names, id: \.self) { row($0) }
                            .onMove { store.move(from: $0, to: $1) }
                    }
                }

                if !suggestions.isEmpty {
                    CollapsibleSection(id: "staples.suggestions", title: "You Buy These Often", count: suggestions.count, color: Theme.gold) {
                        ForEach(suggestions, id: \.self) { name in
                            HStack {
                                FoodIconView(name: name)
                                Text(name.capitalized(with: .current))
                                Spacer()
                                Button("Make a Staple", systemImage: "plus.circle.fill") { withAnimation { store.add(name) } }
                                    .labelStyle(.iconOnly)
                                    .buttonStyle(.plain)
                                    .font(.title3)
                                    .foregroundStyle(Theme.saffron)
                            }
                        }
                    } footer: {
                        Text("Bought or used at least twice in the last 90 days.")
                    }
                }
            }
            .themedList()
            // Frozen top: the counts, the add field and Add Missing stay put while the list scrolls.
            .frozenTop(guide: .staples) {
                #if os(iOS)
                KitchenPicker()
                #endif
                    Masthead(leading: "Kitchen staples",
                             trailing: missing.isEmpty ? "\(store.names.count) · all stocked" : "\(store.names.count) · \(missing.count) out")
                    AddField(prompt: "Add a staple", text: $newStaple, focus: $addFieldFocused,
                             suggest: { Autocomplete.groceries($0, exclude: Set(store.names)) }) {
                        withAnimation { store.add(newStaple) }
                        newStaple = ""
                    }
                    .addFieldCard()
                    Group {
                        if let addedCount {
                            Text("Added \(addedCount) to your shopping list.")
                        } else {
                            Text("Things you always keep in the kitchen. Tap \(Image(systemName: "cart.badge.plus")) to put one on the list, \(Image(systemName: "house")) when you've bought it.")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    if !missing.isEmpty {
                        Button(action: addMissing) {
                            Label("Add Missing to List (\(missing.count))", systemImage: "cart.badge.plus")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .controlSize(.large)
                        .fontWeight(.semibold)
                        .sensoryFeedback(.success, trigger: addedCount) { _, new in new != nil }
                    }
            }
            .brandTitle("Staples")
            .kitchenSwitcher()
            .categoryPage($openCategory, groups: groups) { names in ForEach(names, id: \.self) { row($0) } }
            .toolbar { if sectionActive {
                #if os(macOS)
                ToolbarSpacer(.flexible)
                #endif
                ToolbarItem(placement: .trailingActions) {
                    KitchenLayoutMenu(layout: $layout)
                }
            } }
            .task(id: categoryTaskID) {
                guard layout.isGrouped else { return }
                await StoreSections.shared.load(store.names.map { MatchRequestItem(key: ShoppingKey.make($0), name: $0) })
            }
        }
    }

    private func row(_ name: String) -> some View {
        let state = status(name)
        return HStack(spacing: 12) {
            FoodIconView(name: name)
            VStack(alignment: .leading, spacing: 2) {
                Text(name.capitalized(with: .current))
                    .font(.body.weight(.medium))
                switch state {
                case .atHome(let item):
                    Label(item.daysLeft <= 0 ? "At home · use today" : "At home · \(item.daysLeft) day\(item.daysLeft == 1 ? "" : "s") left",
                          systemImage: "house.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(item.useSoon ? Theme.chili : Theme.herb)
                case .onList:
                    Label("On your list", systemImage: "cart.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.saffron)
                case .out:
                    Text("Not at home")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            Button("Add to List", systemImage: "cart.badge.plus") { addToList(name) }
                .labelStyle(.iconOnly)
                .disabled(isOnList(state))
            Button("Got It", systemImage: "house") { gotIt(name) }
                .labelStyle(.iconOnly)
        }
        .buttonStyle(.borderless)
        .font(.body)
        .swipeActions(edge: .trailing) {
            Button("Remove", systemImage: "minus.circle", role: .destructive) { withAnimation { store.remove(name) } }
        }
        .contextMenu {
            Button("Add to List", systemImage: "cart.badge.plus") { addToList(name) }
            Button("Got It (Add to At Home)", systemImage: "house") { gotIt(name) }
            Divider()
            Button("Remove From Staples", systemImage: "minus.circle", role: .destructive) { withAnimation { store.remove(name) } }
        }
    }

    private func addToList(_ name: String) {
        let item = context.addToShoppingList(name: name)
        item?.haveIt = false
        withAnimation { addedCount = nil }
    }

    /// Bought it: into At Home (dated today), and off the list if it was there.
    private func gotIt(_ name: String) {
        let key = ShoppingKey.make(name)
        context.addToInventory(name: name, key: key)
        for listed in listItems where matches(listed.key, key) { context.delete(listed) }
        Task { await UseByReminders.requestPermissionIfNeeded() }
    }

    private func addMissing() {
        let names = missing
        for name in names {
            let item = context.addToShoppingList(name: name)
            item?.haveIt = false
        }
        withAnimation { addedCount = names.count }
    }
}
