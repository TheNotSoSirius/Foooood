//
//  KitchenView.swift
//  Foooood
//
//  The Kitchen tab: the shopping list and what's at home, switched with a segmented control at the top.
//

import SwiftUI

enum KitchenSection: String, CaseIterable, Identifiable {
    case list = "List"
    case pantry = "At Home"
    var id: Self { self }
    static let storageKey = "kitchenSection"
}

struct KitchenView: View {
    @AppStorage(KitchenSection.storageKey) private var section: KitchenSection = .list

    var body: some View {
        switch section {
        case .list: ShoppingListView()
        case .pantry: InventoryView()
        }
    }
}

private struct KitchenSwitcher: ViewModifier {
    @AppStorage(KitchenSection.storageKey) private var section: KitchenSection = .list

    func body(content: Content) -> some View {
        content.toolbar {
            ToolbarItem(placement: .principal) {
                Picker("Kitchen", selection: $section.animation()) {
                    ForEach(KitchenSection.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .fixedSize()
            }
        }
    }
}

extension View {
    /// The List / At Home switch in the navigation bar.
    func kitchenSwitcher() -> some View { modifier(KitchenSwitcher()) }
}
