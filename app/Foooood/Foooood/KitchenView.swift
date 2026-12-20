//
//  KitchenView.swift
//  Foooood
//
//  The Kitchen tab: the shopping list, what's at home and the staples, switched with a segmented control at the top.
//

import SwiftUI

enum KitchenSection: String, CaseIterable, Identifiable {
    case list = "List"
    case pantry = "At Home"
    case staples = "Staples"
    var id: Self { self }
    static let storageKey = "kitchenSection"
}

struct KitchenView: View {
    @AppStorage(KitchenSection.storageKey) private var section: KitchenSection = .list

    var body: some View {
        switch section {
        case .list: ShoppingListView()
        case .pantry: InventoryView()
        case .staples: StaplesView()
        }
    }
}

private struct KitchenSwitcher: ViewModifier {
    @AppStorage(KitchenSection.storageKey) private var section: KitchenSection = .list

    func body(content: Content) -> some View {
        #if os(macOS)
        // The Mac has a tab for each part, so no second switch.
        content
        #else
        content.toolbar {
            ToolbarItem(placement: .principal) {
                Picker("Kitchen", selection: $section.animation()) {
                    ForEach(KitchenSection.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .fixedSize()
            }
        }
        #endif
    }
}

extension View {
    /// The List / At Home switch in the navigation bar.
    func kitchenSwitcher() -> some View { modifier(KitchenSwitcher()) }
}
