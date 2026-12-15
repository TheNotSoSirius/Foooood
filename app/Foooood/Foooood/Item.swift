//
//  Item.swift
//  Foooood
//
//  Created by Smit Thakkar on 12/14/26.
//

import Foundation
import SwiftData

@Model
final class Item {
    var timestamp: Date
    
    init(timestamp: Date) {
        self.timestamp = timestamp
    }
}
