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
    /// False while this screen sits hidden behind another Mac section; its toolbar then stays out of the window.
    @Environment(\.sectionActive) private var sectionActive
    @AppStorage(KitchenSection.storageKey) private var section: KitchenSection = .list

    func body(content: Content) -> some View {
        content.toolbar { if sectionActive {
            ToolbarItem(placement: .principal) {
                Picker("Kitchen", selection: $section.animation()) {
                    ForEach(KitchenSection.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .fixedSize()
            }
        } }
    }
}

extension View {
    /// The List / At Home switch in the navigation bar.
    func kitchenSwitcher() -> some View { modifier(KitchenSwitcher()) }
}
