import UIKit

/// The child page receives keyboard-guide layouts that don't resize the tab controller.
final class WorkspacePage: UIViewController {
    var layoutChanged: (() -> Void)?

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutChanged?()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        layoutChanged?()
    }
}

/// A plain control keeps the edges of both labels outside the mask of a configured button.
final class ConversationTitle: UIButton {
    private let heading = UILabel()
    private let context = UILabel()

    init(title: String, subtitle: String?, action: UIAction?) {
        super.init(frame: .zero)
        heading.text = title
        context.text = subtitle
        context.textColor = UIColor { traits in
            let dark = traits.userInterfaceStyle == .dark
            let increased = traits.accessibilityContrast == .high
            let level: CGFloat = increased ? (dark ? 212 : 64) : (dark ? 163 : 115)
            return UIColor(white: level / 255, alpha: 1)
        }
        for label in [heading, context] {
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
            label.lineBreakMode = .byTruncatingTail
            label.isAccessibilityElement = false
            addSubview(label)
        }
        isAccessibilityElement = true
        accessibilityLabel = [title, subtitle].compactMap { $0 }.joined(separator: ", ")
        accessibilityTraits = action == nil ? .header : .button
        isUserInteractionEnabled = action != nil
        if let action { addAction(action, for: .primaryActionTriggered) }
        setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        showsLargeContentViewer = true
        largeContentTitle = accessibilityLabel
        addInteraction(UILargeContentViewerInteraction())
        refreshFonts()
        sizeToFit()
    }

    required init?(coder: NSCoder) { return nil }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory ||
            previous?.legibilityWeight != traitCollection.legibilityWeight {
            refreshFonts()
        }
    }

    private func refreshFonts() {
        heading.font = .preferredFont(forTextStyle: .headline, compatibleWith: traitCollection)
        context.font = .preferredFont(forTextStyle: .caption1, compatibleWith: traitCollection)
        invalidateIntrinsicContentSize()
        setNeedsLayout()
    }

    override var intrinsicContentSize: CGSize {
        let first = heading.intrinsicContentSize
        let second = context.intrinsicContentSize
        let horizontal = layoutMargins.left + layoutMargins.right
        return CGSize(width: max(44, ceil(max(first.width, second.width)) + horizontal),
                      height: max(44, ceil(first.height) + max(0, ceil(second.height))))
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let preferred = intrinsicContentSize
        return CGSize(width: size.width > 0 ? min(size.width, preferred.width) : preferred.width,
                      height: size.height > 0 ? min(size.height, preferred.height) : preferred.height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        let first = ceil(heading.intrinsicContentSize.height)
        let second = max(0, ceil(context.intrinsicContentSize.height))
        let total = max(1, first + second)
        // Only compress the line pair when the native bar cannot grow any further.
        let factor = min(1, bounds.height / total)
        var y = (bounds.height - total * factor) / 2
        for (label, height) in [(heading, first), (context, second)] {
            label.transform = .identity
            label.bounds = CGRect(x: 0, y: 0, width: bounds.width / factor, height: height)
            label.center = CGPoint(x: bounds.midX, y: y + height * factor / 2)
            label.transform = CGAffineTransform(scaleX: factor, y: factor)
            y += height * factor
        }
    }
}

/// The DOM button owns subsequent taps, including after the list has scrolled away.
final class WorkspaceMenuAnchor: UIButton {
    override var canBecomeFocused: Bool { false }
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }
}
