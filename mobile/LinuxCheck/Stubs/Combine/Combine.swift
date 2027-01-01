// Stand-in for the part of Combine the app engine declares against, for tests on Linux only.
// It stores values and never publishes anything.
public protocol ObservableObject: AnyObject {}

@propertyWrapper
public struct Published<Value> {
    public var wrappedValue: Value
    public init(wrappedValue: Value) { self.wrappedValue = wrappedValue }
}
