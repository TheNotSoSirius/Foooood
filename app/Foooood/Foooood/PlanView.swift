//
//  PlanView.swift
//  Foooood
//
//  Phase 3 / S4: "buy what from where". The server works out, for every item to buy, what you'd actually pay at each
//  store (whole packs, per-lb produce, multi-buys), then the stores with the lowest total. An extra store has to save
//  more than the threshold below to be worth the trip.
//

import SwiftUI

struct PlanRequestItem: Encodable, Sendable {
    let key: String
    let name: String
    let amounts: [ShoppingAmount]
}

struct PlanResponse: Decodable, Sendable {
    let threshold: Double
    let total: Double
    let stores: [PlanStore]
    let missing: [PlanMissing]
    let singleStore: PlanSingle?
    let savings: Double?
    let estimates: Int
    let capped: Bool
}

struct PlanStore: Decodable, Sendable {
    let storeId: String
    let storeName: String
    let subtotal: Double
    let items: [PlanLine]
}

struct PlanLine: Decodable, Sendable {
    let key: String
    let name: String
    let product: String
    let sizeText: String?
    let source: String
    let note: String?
    let validTo: String?
    let cost: Double
    /// "2 × $3.55", "≈ 2.2 lb at $0.59/lb", "2 × $3.00 (2 for $6.00) (must buy 2)"
    let buy: String
    /// The amount couldn't be worked out from the list, so one pack (or one pound) is counted.
    let estimate: Bool
}

struct PlanMissing: Decodable, Sendable {
    let key: String
    let name: String
}

struct PlanSingle: Decodable, Sendable {
    let storeId: String
    let storeName: String
    let total: Double
    let missing: Int
}

struct PlanView: View {
    let items: [PlanRequestItem]

    @AppStorage("extraStopThreshold") private var threshold = 5.0
    @State private var plan: PlanResponse?
    @State private var errorText: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            if let plan {
                summarySection(plan)
                ForEach(plan.stores, id: \.storeId) { store in
                    Section {
                        ForEach(store.items, id: \.key) { line in
                            PlanLineRow(line: line)
                        }
                    } header: {
                        HStack {
                            StoreBadge(storeId: store.storeId, name: store.storeName, prominent: true)
                            Spacer()
                            Text(money(store.subtotal))
                                .font(.subheadline.weight(.semibold).monospacedDigit())
                                .foregroundStyle(.primary)
                        }
                        .textCase(nil)
                    }
                }
                if !plan.missing.isEmpty {
                    Section {
                        ForEach(plan.missing, id: \.key) { item in
                            Text(item.name.capitalized(with: .current))
                        }
                    } header: {
                        Text("No price found (\(plan.missing.count))")
                    } footer: {
                        Text("Not in any store's prices yet. List items are searched on the next store run.")
                    }
                }
                if plan.estimates > 0 || plan.capped {
                    Section {
                        if plan.estimates > 0 {
                            Text("≈ marks items where the amount needed couldn't be worked out, so one pack or one pound is counted.")
                        }
                        if plan.capped {
                            Text("Some products couldn't be checked today; they're left out until tomorrow.")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
            } else if let errorText {
                ContentUnavailableView {
                    Label("Couldn't make a plan", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(errorText)
                } actions: {
                    Button("Try Again") { Task { await load() } }
                }
            } else {
                HStack {
                    Spacer()
                    ProgressView("Finding the cheapest stores…")
                    Spacer()
                }
                .listRowBackground(Color.clear)
                .padding(.vertical, 40)
            }
        }
        .themedList()
        .navigationTitle("Where to Buy")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { dismiss() }
            }
        }
        .task(id: threshold) {
            if plan != nil { try? await Task.sleep(for: .milliseconds(400)) } // stepper taps: ask once
            guard !Task.isCancelled else { return }
            await load()
        }
        .refreshable { await load() }
    }

    @ViewBuilder
    private func summarySection(_ plan: PlanResponse) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(money(plan.total))
                    .font(.system(.largeTitle, design: .serif).weight(.bold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.saffron)
                Text(summary(plan))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .combine)

            Stepper(value: $threshold, in: 0...25, step: 1) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Extra stop worth it from \(money(threshold))")
                    Text("A second store is added only if it saves more than this.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private func summary(_ plan: PlanResponse) -> String {
        let count = plan.stores.count
        var text = count == 0 ? "No prices found yet" : count == 1 ? "All at \(plan.stores[0].storeName)" : "\(count) stores"
        if let savings = plan.savings, let single = plan.singleStore, savings > 0 {
            text += " · saves \(money(savings)) vs \(single.storeName) only"
        } else if count > 1, let single = plan.singleStore, single.missing > plan.missing.count {
            let gap = single.missing - plan.missing.count
            text += " · \(single.storeName) alone is missing \(gap) item\(gap == 1 ? "" : "s")"
        }
        return text
    }

    private func load() async {
        do {
            plan = try await APIClient().plan(items, threshold: threshold)
            errorText = nil
        } catch {
            if !error.isCancellation { errorText = error.localizedDescription }
        }
    }

    private func money(_ value: Double) -> String { StoreMatch.money(value) }
}

private struct PlanLineRow: View {
    let line: PlanLine

    private var sourceTag: String? {
        switch line.source {
        case "flyer": "ad"
        case "receipt": "receipt"
        default: nil
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                FoodIconView(name: line.name)
                Text(line.name.capitalized(with: .current))
                    .fontWeight(.semibold)
                Spacer(minLength: 8)
                Text((line.estimate ? "≈ " : "") + StoreMatch.money(line.cost))
                    .font(.body.monospacedDigit())
            }
            Text(([line.product, line.sizeText].compactMap { $0 }).joined(separator: " · "))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            Text(([line.buy, sourceTag].compactMap { $0 }).joined(separator: " · "))
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
            if let note = line.note {
                Label(note, systemImage: "info.circle")
                    .font(.caption)
                    .foregroundStyle(Theme.saffron)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
