//
//  SpendingView.swift
//  Foooood
//
//  This month's groceries: the total, by store, what Where to Buy saved, and each purchase. Checked-off items
//  count at their best known price (marked ≈); scanned receipts count what was really paid.
//

import Charts
import SwiftUI

struct SpendingView: View {
    let api: APIClient
    @State private var month = SpendLog.month()
    @State private var showingReceipt = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            Masthead(leading: Date.now.formatted(.dateTime.month(.wide).year()), trailing: "Groceries")
                .mastheadRow()

            Section {
                HStack(alignment: .firstTextBaseline) {
                    Text(StoreMatch.money(month.total))
                        .font(.system(.largeTitle, design: .serif).weight(.bold))
                        .contentTransition(.numericText())
                    Spacer()
                    if month.lastMonthTotal > 0 {
                        Text("\(StoreMatch.money(month.lastMonthTotal)) last month")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                if month.saved >= 0.5 {
                    Label("About \(StoreMatch.money(month.saved)) less than average store prices", systemImage: "arrow.down.right.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.herb)
                }
                if !month.byStore.isEmpty {
                    Chart(month.byStore, id: \.store) { row in
                        BarMark(x: .value("Spent", row.amount), y: .value("Store", row.store))
                            .foregroundStyle(Theme.saffron.gradient)
                            .cornerRadius(6)
                            .annotation(position: .trailing) {
                                Text(StoreMatch.money(row.amount)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                            }
                    }
                    .chartXAxis(.hidden)
                    .frame(height: CGFloat(month.byStore.count) * 36 + 10)
                    .accessibilityLabel("Spending by store")
                }
            } footer: {
                Text("Checked-off items count at their best known price (≈). Scanned receipts count what you really paid.")
            }

            if !month.entries.isEmpty {
                Section {
                    ForEach(month.entries) { entry in
                        HStack(alignment: .firstTextBaseline) {
                            FoodIconView(name: entry.name)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.name.capitalized(with: .current))
                                Text([entry.store, entry.date.formatted(.dateTime.month(.abbreviated).day())].compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text((entry.fromReceipt ? "" : "≈ ") + StoreMatch.money(entry.amount))
                                .monospacedDigit()
                                .foregroundStyle(entry.fromReceipt ? .primary : .secondary)
                        }
                    }
                } header: {
                    SectionHeading(title: "Purchases", count: month.entries.count)
                }
            }
        }
        .themedList()
        .overlay {
            if month.entries.isEmpty {
                ContentUnavailableView {
                    Label("Nothing Yet This Month", systemImage: "chart.bar")
                } description: {
                    Text("Check items off your list, or scan a receipt, and your spending shows up here.")
                }
                .allowsHitTesting(false)
            }
        }
        .navigationTitle("Spending")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { dismiss() }
            }
            #if os(macOS)
            ToolbarSpacer(.flexible) // the buttons sit at the right edge, away from the back button and logo
            #endif
            ToolbarItem(placement: .trailingActions) {
                Button("Scan Receipt", systemImage: "receipt") { showingReceipt = true }
            }
        }
        .sheet(isPresented: $showingReceipt) {
            ReceiptSheet(api: api) { withAnimation { month = SpendLog.month() } }
        }
    }
}
