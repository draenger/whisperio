// Stand-in for Apple's Security framework: an in-memory keychain, for tests on Linux only.
import Foundation

public typealias CFDictionary = [String: Any]
public typealias CFTypeRef = Any
public typealias OSStatus = Int32

public let kSecClass = "class"
public let kSecClassGenericPassword = "genp"
public let kSecAttrService = "svce"
public let kSecAttrAccount = "acct"
public let kSecValueData = "v_Data"
public let kSecAttrAccessible = "pdmn"
public let kSecAttrAccessibleWhenUnlockedThisDeviceOnly = "aku"
public let kSecReturnData = "r_Data"
public let kSecMatchLimit = "m_Limit"
public let kSecMatchLimitOne = "m_LimitOne"
public let errSecSuccess: OSStatus = 0
public let errSecItemNotFound: OSStatus = -25300
public let errSecDuplicateItem: OSStatus = -25299

/// Lets a test see what the app had saved when a secret is written, or make that write fail.
public enum KeychainStub {
    nonisolated(unsafe) public static var refuseWrites = false
    /// As on a locked phone.
    nonisolated(unsafe) public static var refuseReads = false
    nonisolated(unsafe) public static var writes = 0
    nonisolated(unsafe) public static var onAdd: (() -> Void)?
}

private final class Items: @unchecked Sendable {
    private let lock = NSLock()
    private var data: [String: Data] = [:]
    func with<T>(_ body: (inout [String: Data]) -> T) -> T {
        lock.lock(); defer { lock.unlock() }
        return body(&data)
    }
}
private let items = Items()
private func name(_ q: CFDictionary) -> String {
    "\(q[kSecAttrService] ?? "")/\(q[kSecAttrAccount] ?? "")"
}

public func SecItemAdd(_ q: CFDictionary, _ out: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {
    KeychainStub.onAdd?()
    KeychainStub.writes += 1
    return items.with {
        if KeychainStub.refuseWrites { return errSecDuplicateItem }
        guard $0[name(q)] == nil else { return errSecDuplicateItem }
        $0[name(q)] = q[kSecValueData] as? Data
        return errSecSuccess
    }
}

public func SecItemUpdate(_ q: CFDictionary, _ new: CFDictionary) -> OSStatus {
    KeychainStub.onAdd?()
    KeychainStub.writes += 1
    return items.with {
        if KeychainStub.refuseWrites { return errSecDuplicateItem }
        guard $0[name(q)] != nil else { return errSecItemNotFound }
        $0[name(q)] = new[kSecValueData] as? Data
        return errSecSuccess
    }
}

public func SecItemCopyMatching(_ q: CFDictionary, _ out: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {
    items.with {
        if KeychainStub.refuseReads { return -25308 }   // errSecInteractionNotAllowed
        guard let found = $0[name(q)] else { return errSecItemNotFound }
        out?.pointee = found
        return errSecSuccess
    }
}

@discardableResult
public func SecItemDelete(_ q: CFDictionary) -> OSStatus {
    KeychainStub.writes += 1
    return items.with { KeychainStub.refuseWrites ? errSecDuplicateItem : $0.removeValue(forKey: name(q)) == nil ? errSecItemNotFound : errSecSuccess }
}
