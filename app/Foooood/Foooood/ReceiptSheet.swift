//
//  ReceiptSheet.swift
//  Foooood
//
//  Phase 4 / Round 3 (S3): photograph a receipt. Claude reads it on the server; you check the lines, then Save:
//  food goes to At Home (dated the receipt day), the same items leave the shopping list, and what you paid goes
//  into this month's spending. Prices at Aldi, Patel, Jewel, Walmart and Costco also feed Where to Buy.
//

import CoreGraphics
import ImageIO
import PhotosUI
import SwiftData
import SwiftUI
import UniformTypeIdentifiers

struct ReceiptSheet: View {
    let api: APIClient
    var onSaved: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @Environment(\.modelContext) private var context
    @State private var picked: [PhotosPickerItem] = []
    @State private var showingCamera = false
    @State private var phase: Phase = .start
    @State private var keepAtHome: Set<Int> = []

    private enum Phase {
        case start
        case reading
        case review(ReceiptResponse)
        case failed(String)
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Scan Receipt")
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                    }
                    if case .review = phase {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Save") { save() }
                        }
                    }
                }
        }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            Task {
                var photos: [Data] = []
                for item in items {
                    if let data = try? await item.loadTransferable(type: Data.self) { photos.append(data) }
                }
                picked = []
                await read(photos)
            }
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $showingCamera) {
            CameraPicker { data in
                Task { await read([data]) }
            }
            .ignoresSafeArea()
        }
        #endif
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .start:
            startView
        case .reading:
            VStack(spacing: 14) {
                ProgressView()
                Text("Reading your receipt…").font(.headline)
                Text("This takes about half a minute.").foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            ContentUnavailableView {
                Label("Couldn't Read It", systemImage: "doc.text.magnifyingglass")
            } description: {
                Text(message)
            } actions: {
                Button("Try Another Photo") { phase = .start }
                    .buttonStyle(.borderedProminent)
            }
        case .review(let receipt):
            review(receipt)
        }
    }

    private var startView: some View {
        VStack(spacing: 18) {
            Image(systemName: "receipt")
                .font(.system(size: 56))
                .foregroundStyle(Theme.saffron)
            Text("Snap a Receipt").dishTitle(.title)
            Text("Lay it flat in good light. A long receipt can be two photos, top half first.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
                .frame(maxWidth: 340)
            #if os(iOS)
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button {
                    showingCamera = true
                } label: {
                    Label("Take Photo", systemImage: "camera").frame(maxWidth: 280)
                }
                .buttonStyle(.borderedProminent)
            }
            #endif
            PhotosPicker(selection: $picked, maxSelectionCount: 3, matching: .images) {
                Label("Choose From Photos", systemImage: "photo.on.rectangle").frame(maxWidth: 280)
            }
            .buttonStyle(.bordered)
        }
        .controlSize(.large)
        .buttonBorderShape(.capsule)
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.page)
    }

    private func review(_ receipt: ReceiptResponse) -> some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text(receipt.storeName).dishTitle(.title2)
                    HStack {
                        if let date = receiptDate(receipt) {
                            Text(date.formatted(date: .abbreviated, time: .omitted))
                        }
                        Spacer()
                        if let total = receipt.total {
                            Text(StoreMatch.money(total)).font(.headline.monospacedDigit())
                        }
                    }
                    .foregroundStyle(.secondary)
                }
                .listRowBackground(Color.clear)
            }
            Section {
                ForEach(Array(receipt.items.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        if item.food {
                            Button {
                                if keepAtHome.contains(index) { keepAtHome.remove(index) } else { keepAtHome.insert(index) }
                            } label: {
                                Image(systemName: keepAtHome.contains(index) ? "house.fill" : "house")
                                    .foregroundStyle(keepAtHome.contains(index) ? Theme.herb : .secondary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(keepAtHome.contains(index) ? "Goes to At Home" : "Not added to At Home")
                        } else {
                            Image(systemName: "bag").foregroundStyle(.tertiary)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.name)
                            Text([item.quantity > 1 ? "\(Int(item.quantity)) ×" : nil, item.sizeText, item.food ? nil : "not food"]
                                .compactMap { $0 }.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                        Text(StoreMatch.money(item.price)).monospacedDigit()
                    }
                }
            } header: {
                SectionHeading(title: "Items", count: receipt.items.count)
            } footer: {
                if receipt.saved > 0 {
                    Text("Tap \(Image(systemName: "house.fill")) to choose what goes to At Home. \(receipt.saved) prices were kept for Where to Buy.")
                } else {
                    Text("Tap \(Image(systemName: "house.fill")) to choose what goes to At Home.")
                }
            }
        }
        .themedList()
    }

    // MARK: Reading and saving

    private func read(_ photos: [Data]) async {
        let slices = photos.flatMap(ReceiptImages.slices(from:)).prefix(6)
        guard !slices.isEmpty else {
            phase = .failed("That photo couldn't be opened.")
            return
        }
        phase = .reading
        do {
            let receipt = try await api.receipt(slices.map { ReceiptImage(mediaType: "image/jpeg", data: $0.base64EncodedString()) })
            keepAtHome = Set(receipt.items.indices.filter { receipt.items[$0].food })
            phase = receipt.items.isEmpty ? .failed("No items could be read. Try a sharper, flatter photo.") : .review(receipt)
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    private func receiptDate(_ receipt: ReceiptResponse) -> Date? {
        guard let text = receipt.date else { return nil }
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.dateFormat = "yyyy-MM-dd"
        return parser.date(from: text)
    }

    private func save() {
        guard case .review(let receipt) = phase else { return }
        let date = min(receiptDate(receipt) ?? .now, .now)
        let onList = (try? context.fetch(FetchDescriptor<ShoppingItem>(predicate: #Predicate { !$0.bought }))) ?? []
        var off = Set<PersistentIdentifier>()
        for (index, item) in receipt.items.enumerated() where item.food {
            let key = ShoppingKey.make(item.key)
            // Ticked off in the store, or this receipt was read before: it's already At Home from this trip.
            if keepAtHome.contains(index), !context.hasInventory(like: key, boughtNear: date) {
                context.addToInventory(name: item.key, key: key, boughtAt: date)
            }
            // Bought: off the shopping list.
            for listed in onList where IngredientMatch.same(listed.key, key) && off.insert(listed.persistentModelID).inserted {
                context.delete(listed)
            }
        }
        SpendLog.recordReceipt(store: receipt.storeName, date: date, items: receipt.items.filter(\.food))
        Task { await UseByReminders.requestPermissionIfNeeded() }
        onSaved()
        dismiss()
    }
}

/// A receipt photo → JPEG slices about twice as tall as wide (≤ 1100 px wide), overlapping 6%, so the text stays
/// large enough to read however long the receipt is.
enum ReceiptImages {
    static func slices(from data: Data) -> [Data] {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true, // camera photos: apply the rotation
                  kCGImageSourceThumbnailMaxPixelSize: 5000,
              ] as CFDictionary)
        else { return [] }
        var width = min(image.width, 1100)
        var height = Int(Double(image.height) * Double(width) / Double(image.width))
        // More than 6 slices: shrink a little until it fits (the server takes 6 images).
        while sliceCount(width: width, height: height) > 6 {
            width = Int(Double(width) * 0.85)
            height = Int(Double(image.height) * Double(width) / Double(image.width))
        }
        guard let scaled = draw(image, width: width, height: height) else { return [] }
        let sliceHeight = width * 2
        guard height > Int(Double(sliceHeight) * 1.2) else { return jpeg(scaled).map { [$0] } ?? [] }
        let step = Int(Double(sliceHeight) * 0.94)
        var out: [Data] = []
        var top = 0
        while top < height {
            let rect = CGRect(x: 0, y: top, width: width, height: min(sliceHeight, height - top))
            if let piece = scaled.cropping(to: rect), let data = jpeg(piece) { out.append(data) }
            if top + sliceHeight >= height { break }
            top += step
        }
        return out
    }

    private static func sliceCount(width: Int, height: Int) -> Int {
        let sliceHeight = Double(width * 2)
        guard Double(height) > sliceHeight * 1.2 else { return 1 }
        return Int(ceil((Double(height) - sliceHeight) / (sliceHeight * 0.94))) + 1
    }

    private static func draw(_ image: CGImage, width: Int, height: Int) -> CGImage? {
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return context.makeImage()
    }

    private static func jpeg(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.72] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }
}

#if os(iOS)
/// The iPhone camera, for one photo.
struct CameraPicker: UIViewControllerRepresentable {
    let onPhoto: (Data) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage, let data = image.jpegData(compressionQuality: 0.9) {
                parent.onPhoto(data)
            }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            parent.dismiss()
        }
    }
}
#endif
