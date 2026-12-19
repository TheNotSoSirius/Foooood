//
//  Scaling.swift
//  Foooood
//
//  The serving scaler: ingredient amounts for more or fewer servings, written the way a cook reads them
//  ("1½ cups", "250 g").
//

import Foundation

extension Recipe.Ingredient {
    /// This ingredient for `factor` times the recipe's servings. Without a number it stays as written.
    func scaled(by factor: Double) -> Recipe.Ingredient {
        guard factor != 1, let quantity else { return self }
        let value = quantity * factor
        let amount = [QuantityText.format(value), unit].compactMap { $0 }.joined(separator: " ")
        return Recipe.Ingredient(name: name, text: "\(amount) \(name)", quantity: value, unit: unit, optional: optional)
    }
}

enum QuantityText {
    /// 0.5 → "½", 1.333 → "1⅓", 2 → "2", 375 → "375", 2.2 → "2.2".
    static func format(_ value: Double) -> String {
        if value >= 10 { return value.formatted(.number.precision(.fractionLength(0))) }
        let whole = value.rounded(.down)
        let fraction = value - whole
        let marks: [(Double, String)] = [(0, ""), (0.125, "⅛"), (0.25, "¼"), (1.0 / 3, "⅓"), (0.5, "½"),
                                         (2.0 / 3, "⅔"), (0.75, "¾"), (1, "")]
        if let best = marks.min(by: { abs($0.0 - fraction) < abs($1.0 - fraction) }), abs(best.0 - fraction) < 0.04 {
            let w = best.0 == 1 ? whole + 1 : whole
            if best.1.isEmpty { return Int(w).formatted() }
            return w == 0 ? best.1 : "\(Int(w))\(best.1)"
        }
        return value.formatted(.number.precision(.fractionLength(0...1)))
    }
}
