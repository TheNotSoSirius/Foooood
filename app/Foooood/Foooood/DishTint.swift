//
//  DishTint.swift
//  Foooood
//
//  Each recipe takes its color from its dish photo: the average of the food's colors (saturated pixels count
//  most, so the pan and the table don't), then set to a brightness that keeps text readable in light and dark.
//

import CoreGraphics
import ImageIO
import SwiftUI

enum DishTint {
    struct HSB: Equatable {
        let hue: Double
        let saturation: Double
        let brightness: Double
    }

    private static var cache: [URL: HSB] = [:]

    static func color(_ tint: HSB, dark: Bool) -> Color {
        let saturation = min(max(tint.saturation, 0.45), 0.85)
        return Color(hue: tint.hue, saturation: dark ? saturation * 0.75 : saturation, brightness: dark ? 0.88 : 0.48)
    }

    static func tint(for url: URL?) async -> HSB? {
        guard let url else { return nil }
        if let hit = cache[url] { return hit }
        guard let (data, _) = try? await URLSession.shared.data(from: url),
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceThumbnailMaxPixelSize: 96,
              ] as CFDictionary)
        else { return nil }
        guard let result = average(image) else { return nil }
        cache[url] = result
        return result
    }

    /// Weighted average of the middle of the picture (thumbnails often have bars and text at the edges).
    private static func average(_ image: CGImage) -> HSB? {
        let size = 24
        var pixels = [UInt8](repeating: 0, count: size * size * 4)
        let drawn: Bool = pixels.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(data: buffer.baseAddress, width: size, height: size, bitsPerComponent: 8,
                                          bytesPerRow: size * 4, space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            let s = CGFloat(size)
            context.draw(image, in: CGRect(x: -s * 0.3, y: -s * 0.3, width: s * 1.6, height: s * 1.6))
            return true
        }
        guard drawn else { return nil }
        var r = 0.0, g = 0.0, b = 0.0, total = 0.0
        for i in stride(from: 0, to: pixels.count, by: 4) {
            let pr = Double(pixels[i]) / 255, pg = Double(pixels[i + 1]) / 255, pb = Double(pixels[i + 2]) / 255
            let hsb = toHSB(pr, pg, pb)
            let weight = hsb.saturation * hsb.saturation * ((0.2...0.97).contains(hsb.brightness) ? 1 : 0.05)
            r += pr * weight; g += pg * weight; b += pb * weight; total += weight
        }
        guard total > 0.5 else { return nil } // a grey picture: keep saffron
        return toHSB(r / total, g / total, b / total)
    }

    private static func toHSB(_ r: Double, _ g: Double, _ b: Double) -> HSB {
        let maxV = max(r, g, b), minV = min(r, g, b), delta = maxV - minV
        var hue = 0.0
        if delta > 0 {
            if maxV == r { hue = ((g - b) / delta).truncatingRemainder(dividingBy: 6) }
            else if maxV == g { hue = (b - r) / delta + 2 }
            else { hue = (r - g) / delta + 4 }
            hue /= 6
            if hue < 0 { hue += 1 }
        }
        return HSB(hue: hue, saturation: maxV == 0 ? 0 : delta / maxV, brightness: maxV)
    }
}

/// A soft light that sweeps across a view twice, e.g. over a new Top 3 card. Off with Reduce Motion.
struct Shine: ViewModifier {
    let active: Bool
    var cornerRadius: CGFloat = 26
    @State private var phase: CGFloat = -1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.overlay {
            if active && !reduceMotion {
                GeometryReader { geo in
                    LinearGradient(colors: [.clear, .white.opacity(0.5), .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: geo.size.width * 0.45, height: geo.size.height * 1.4)
                        .rotationEffect(.degrees(18))
                        .offset(x: phase * geo.size.width * 1.3, y: -geo.size.height * 0.2)
                        .blendMode(.plusLighter)
                }
                .clipShape(.rect(cornerRadius: cornerRadius))
                .allowsHitTesting(false)
                .onAppear {
                    phase = -1
                    withAnimation(.easeInOut(duration: 1.3).delay(0.5).repeatCount(2, autoreverses: false)) { phase = 1.2 }
                }
            }
        }
    }
}

extension View {
    func shine(_ active: Bool, cornerRadius: CGFloat = 26) -> some View {
        modifier(Shine(active: active, cornerRadius: cornerRadius))
    }
}
