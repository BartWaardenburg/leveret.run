@preconcurrency import MapLibre
import CoreLocation
import LeveretCore
import Observation
import SwiftUI
import UIKit

/// How a map answers touches.
enum MapMode: Hashable, Sendable {
    /// The map is a picture in a scroll view: it takes no touch, so a swipe always scrolls the page.
    case inline
    /// The runner moves, zooms and turns the map.
    case interactive
}

/// Why the map does not show the position of the runner.
enum MapLocationProblem: Hashable, Sendable {
    case notAllowed
    case notFound
    /// The position is outside the offline pack, where the map has no tiles.
    case outsidePack
}

/// The camera of one map: its scale and direction for the controls, and the moves that a control starts.
@MainActor
@Observable
final class MapCamera {
    /// The ground meters in one screen point at the middle of the map, or 0 before the map is ready.
    private(set) var metersPerPoint = 0.0
    /// The direction at the top of the map in degrees from north, from 0 to 360.
    private(set) var heading = 0.0
    /// `true` while a tile map shows. The scale bar, the attribution and the map buttons need one.
    private(set) var isLive = false
    var locationProblem: MapLocationProblem?
    @ObservationIgnored private weak var driver: LeveretMapView.Coordinator?

    func attach(_ driver: LeveretMapView.Coordinator) { self.driver = driver }

    /// Takes the scale and the direction of the map.
    func show(metersPerPoint scale: Double, heading: Double) {
        if abs(scale - metersPerPoint) > 0.001 * scale { metersPerPoint = scale }
        if heading != self.heading { self.heading = heading }
        if !isLive { isLive = true }
    }

    /// Forgets the map of `driver` after it leaves the screen. A newer map keeps its values.
    func detach(_ driver: LeveretMapView.Coordinator) {
        guard self.driver === driver else { return }
        self.driver = nil
        (metersPerPoint, heading, isLive) = (0, 0, false)
    }

    /// `true` when the top of the map is not north.
    var isTurned: Bool { min(heading, 360 - heading) > 0.5 }

    /// Shows the whole route with the north at the top.
    func fitRoute() { driver?.fitRoute() }
    func turnNorth() { driver?.turnNorth() }
    /// Shows the position of the runner and moves the map to it. The first call asks for the location permission.
    func showLocation() { driver?.showLocation() }
}

/// A MapLibre map of one route in the Heath style of the colour scheme, without pitch.
///
/// The route goes into the `leveret-route` source of the style after the style loads. The start, the finish and the
/// numbered distance marks are annotation views, because they move apart in screen points at each zoom.
/// The scrub puck is also an annotation view, so a scrub moves one view and feeds no source.
/// With a pack, the camera centre stays inside the pack bounds and the zoom stays at 8 or more, so MapLibre asks
/// for no tile outside the pack.
struct LeveretMapView: UIViewRepresentable {
    let style: ResolvedMapStyle
    let line: RouteLine
    /// The planned route, as a pale line under the route.
    var planned: [GeoPoint] = []
    var unit: DistanceUnitChoice = .km
    var mode = MapMode.inline
    /// The place of the scrub puck.
    var puck: GeoPoint?
    let camera: MapCamera
    /// The parts of the map under the controls at its edges.
    var insets = EdgeInsets()
    /// Takes a tap on the map as its place and the greatest distance of a finger in meters.
    var onTap: ((GeoPoint, Double) -> Void)?

    /// The space around the route when the map fits it.
    static let padding: CGFloat = 24
    /// The greatest distance between a tap and the route line, in points.
    static let tapReach: CGFloat = 24

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> MLNMapView {
        let view = MLNMapView(frame: .zero, styleURL: style.url)
        let isInteractive = mode == .interactive
        view.logoView.isHidden = true
        view.attributionButton.isHidden = true
        view.compassView.isHidden = true
        view.isUserInteractionEnabled = isInteractive
        view.isScrollEnabled = isInteractive
        view.isZoomEnabled = isInteractive
        view.isRotateEnabled = isInteractive
        view.isPitchEnabled = false
        view.showsScale = false
        view.maximumZoomLevel = 18
        view.automaticallyAdjustsContentInset = false
        view.delegate = context.coordinator
        if isInteractive { context.coordinator.addTap(to: view) }
        context.coordinator.update(self, view: view)
        return view
    }

    func updateUIView(_ view: MLNMapView, context: Context) {
        if view.styleURL != style.url { view.styleURL = style.url }
        context.coordinator.update(self, view: view)
    }

    static func dismantleUIView(_ view: MLNMapView, coordinator: Coordinator) {
        view.showsUserLocation = false
        // SwiftUI allows no change of an observed value during its own update.
        Task { coordinator.detach() }
    }

    /// The delegate of the map: it feeds the overlay sources, moves the puck and keeps the camera inside a pack.
    @MainActor
    final class Coordinator: NSObject, @preconcurrency MLNMapViewDelegate {
        private weak var view: MLNMapView?
        private var camera: MapCamera?
        private var line = RouteLine()
        private var planned: [GeoPoint] = []
        private var unit: DistanceUnitChoice?
        private var mode = MapMode.inline
        private var insets = EdgeInsets()
        private var onTap: ((GeoPoint, Double) -> Void)?
        private var scheme: MapScheme = .light
        private var marks: [RouteMarkAnnotation] = []
        private var puck: RouteMarkAnnotation?
        private var packBounds: GeoBounds?
        /// `true` after the first fit of the route.
        private var fitted = false
        /// `true` while the map still shows the whole route, so a change of the insets fits it again.
        private var showsWholeRoute = false
        /// `true` from a tap on `My location` until the map moved to the position.
        private var wantsLocation = false
        private var isUpdating = false

        private var points: [GeoPoint] { line.points }
        private var isMotionReduced: Bool { UIAccessibility.isReduceMotionEnabled }

        func update(_ map: LeveretMapView, view: MLNMapView) {
            isUpdating = true
            defer { isUpdating = false }
            self.view = view
            camera = map.camera
            map.camera.attach(self)
            let isReframed = map.insets != insets
            (mode, insets, onTap) = (map.mode, map.insets, map.onTap)
            let isMoved = map.line.points != points || map.planned != planned
            let isRecoloured = map.line != line
            let isRestyled = map.style.scheme != scheme
            line = map.line
            planned = map.planned
            packBounds = map.style.packBounds
            if isMoved || isRestyled || map.unit != unit {
                unit = map.unit
                scheme = map.style.scheme
                placeMarks(view)
            }
            if isRestyled { removePuck(view) }
            movePuck(to: map.puck, on: view)
            view.minimumZoomLevel = packBounds == nil ? 0 : Double(OfflineMaps.zoomLevels.lowerBound)
            guard let style = view.style else { return }
            if isMoved || isRecoloured { feed(style) }
            if isMoved || (isReframed && showsWholeRoute) { fit(view) }
        }

        /// Clears the camera, so the drawn route shows no control of this map.
        func detach() {
            camera?.detach(self)
            camera = nil
        }

        // MARK: Scrub

        func addTap(to view: MLNMapView) {
            let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
            for case let other as UITapGestureRecognizer in view.gestureRecognizers ?? [] where other.numberOfTapsRequired > 1 {
                tap.require(toFail: other)
            }
            view.addGestureRecognizer(tap)
        }

        @objc private func tapped(_ tap: UITapGestureRecognizer) {
            guard let view else { return }
            let place = view.convert(tap.location(in: view), toCoordinateFrom: view)
            let reach = Double(LeveretMapView.tapReach) * view.metersPerPoint(atLatitude: place.latitude)
            onTap?(GeoPoint(lat: place.latitude, lon: place.longitude), reach)
        }

        /// Moves the puck to `point`. On an interactive map, the camera follows a puck that leaves the free part of the view.
        private func movePuck(to point: GeoPoint?, on view: MLNMapView) {
            guard let point else { return removePuck(view) }
            let coordinate = CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)
            if let puck {
                guard puck.coordinate.latitude != point.lat || puck.coordinate.longitude != point.lon else { return }
                puck.coordinate = coordinate
            } else {
                let added = RouteMarkAnnotation(.puck, at: point)
                puck = added
                view.addAnnotation(added)
            }
            if mode == .interactive { follow(coordinate, on: view) }
        }

        private func removePuck(_ view: MLNMapView) {
            guard let puck else { return }
            view.removeAnnotation(puck)
            self.puck = nil
        }

        private func follow(_ coordinate: CLLocationCoordinate2D, on view: MLNMapView) {
            let bounds = view.bounds
            guard fitted, bounds.width > 0 else { return }
            guard let shift = MapViewport(size: bounds.size, insets: insets).shift(for: view.convert(coordinate, toPointTo: view).place) else { return }
            showsWholeRoute = false
            let middle = CGPoint(x: bounds.midX, y: bounds.midY)
            let from = view.convert(middle, toCoordinateFrom: view)
            let to = view.convert(CGPoint(x: middle.x + shift.x, y: middle.y + shift.y), toCoordinateFrom: view)
            let centre = view.centerCoordinate
            let next = view.camera
            next.centerCoordinate = inPack(CLLocationCoordinate2D(
                latitude: centre.latitude + to.latitude - from.latitude, longitude: centre.longitude + to.longitude - from.longitude
            ))
            view.setCamera(next, withDuration: isMotionReduced ? 0 : 0.2, animationTimingFunction: CAMediaTimingFunction(name: .easeOut))
        }

        /// The nearest place inside the pack, or `coordinate` for online tiles.
        private func inPack(_ coordinate: CLLocationCoordinate2D) -> CLLocationCoordinate2D {
            guard let packBounds else { return coordinate }
            return CLLocationCoordinate2D(
                latitude: min(packBounds.north, max(packBounds.south, coordinate.latitude)),
                longitude: min(packBounds.east, max(packBounds.west, coordinate.longitude))
            )
        }

        // MARK: Controls

        func fitRoute() {
            guard let view else { return }
            fit(view, duration: isMotionReduced ? 0 : 0.3)
        }

        func turnNorth() { view?.setDirection(0, animated: !isMotionReduced) }

        func showLocation() {
            guard let view else { return }
            wantsLocation = true
            // MapLibre asks for the permission when the runner has not answered yet.
            view.showsUserLocation = true
            switch view.locationManager.authorizationStatus {
            case .denied, .restricted: refuseLocation(.notAllowed)
            default: centreOnLocation(view)
            }
        }

        private func centreOnLocation(_ view: MLNMapView) {
            guard wantsLocation, let location = view.userLocation?.location, location.horizontalAccuracy >= 0 else { return }
            wantsLocation = false
            let place = GeoPoint(lat: location.coordinate.latitude, lon: location.coordinate.longitude)
            guard packBounds?.contains(place) ?? true else {
                camera?.locationProblem = .outsidePack
                return
            }
            showsWholeRoute = false
            view.setCenter(location.coordinate, animated: !isMotionReduced)
        }

        private func refuseLocation(_ problem: MapLocationProblem) {
            guard wantsLocation else { return }
            wantsLocation = false
            view?.showsUserLocation = false
            camera?.locationProblem = problem
        }

        func mapView(_ mapView: MLNMapView, didUpdate userLocation: MLNUserLocation?) { centreOnLocation(mapView) }

        func mapView(_ mapView: MLNMapView, didFailToLocateUserWithError error: any Error) {
            // The system reports an unknown location while it still searches.
            guard (error as? CLError)?.code != .locationUnknown else { return }
            refuseLocation((error as? CLError)?.code == .denied ? .notAllowed : .notFound)
        }

        func mapView(_ mapView: MLNMapView, didChangeLocationManagerAuthorization manager: any MLNLocationManager) {
            if [.denied, .restricted].contains(manager.authorizationStatus) { refuseLocation(.notAllowed) }
        }

        /// Gives the scale and the direction to the controls. SwiftUI allows no change of a value during its own update.
        private func publish(_ view: MLNMapView) {
            guard !isUpdating else {
                Task { [weak self, weak view] in if let view { self?.publish(view) } }
                return
            }
            guard let camera, view.bounds.width > 0 else { return }
            let scale = view.metersPerPoint(atLatitude: view.centerCoordinate.latitude)
            camera.show(metersPerPoint: scale, heading: view.direction)
        }

        // MARK: Map

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            if let chevron = Self.chevron { style.setImage(chevron, forName: DesignTokens.Map.chevronImage) }
            feed(style)
            // The route is in view before the tiles are here, also when a slow network never completes the map.
            if !fitted { fit(mapView) }
        }

        func mapView(_ mapView: MLNMapView, regionWillChangeWith reason: MLNCameraChangeReason, animated: Bool) {
            if !reason.isDisjoint(with: Self.gestures) { showsWholeRoute = false }
        }

        func mapViewDidFinishLoadingMap(_ mapView: MLNMapView) {
            if !fitted { fit(mapView) }
            arrangeMarks(mapView)
            publish(mapView)
        }

        func mapViewRegionIsChanging(_ mapView: MLNMapView) {
            arrangeMarks(mapView)
            publish(mapView)
        }

        func mapView(_ mapView: MLNMapView, regionDidChangeAnimated animated: Bool) {
            arrangeMarks(mapView)
            publish(mapView)
        }

        func mapView(_ mapView: MLNMapView, viewFor annotation: any MLNAnnotation) -> MLNAnnotationView? {
            (annotation as? RouteMarkAnnotation).map { RouteMarkView(kind: $0.kind, theme: scheme.theme) }
        }

        func mapView(_ mapView: MLNMapView, didAdd annotationViews: [MLNAnnotationView]) {
            arrangeMarks(mapView)
        }

        /// Replaces the marks after a change of the route or the unit.
        private func placeMarks(_ view: MLNMapView) {
            view.removeAnnotations(marks)
            marks = []
            guard let first = points.first, let last = points.last, points.count > 1, let unit else { return }
            marks = [RouteMarkAnnotation(.start, at: first), RouteMarkAnnotation(.finish, at: last)]
                + RouteMarks.distances(points, unit: unit).map { RouteMarkAnnotation(.distance($0.number), at: $0.point) }
            view.addAnnotations(marks)
        }

        /// Moves the start and the finish apart and hides each distance mark that touches another mark.
        private func arrangeMarks(_ view: MLNMapView) {
            guard marks.count > 1 else { return }
            let places = marks.map { view.convert($0.coordinate, toPointTo: view).place }
            let layout = RouteMarks.layout(
                start: places[0], finish: places[1], marks: Array(places.dropFirst(2)), diameter: Double(RouteMarkStyle.endDiameter),
                spacing: 0
            )
            let shown = Set(layout.shown)
            for (index, mark) in marks.enumerated() {
                guard let markView = view.view(for: mark) else { continue }
                switch index {
                case 0: markView.centerOffset = CGVector(dx: layout.start.x - places[0].x, dy: layout.start.y - places[0].y)
                case 1: markView.centerOffset = CGVector(dx: layout.finish.x - places[1].x, dy: layout.finish.y - places[1].y)
                default: markView.alpha = shown.contains(index - 2) ? 1 : 0
                }
            }
        }

        func mapView(_ mapView: MLNMapView, shouldChangeFrom oldCamera: MLNMapCamera, to newCamera: MLNMapCamera) -> Bool {
            guard let packBounds else { return true }
            let centre = newCamera.centerCoordinate
            return packBounds.contains(GeoPoint(lat: centre.latitude, lon: centre.longitude))
        }

        /// Puts the route lines into the overlay source of the style.
        private func feed(_ style: MLNStyle) {
            let encoding = String.Encoding.utf8.rawValue
            if let route = style.source(withIdentifier: "leveret-route") as? MLNShapeSource {
                route.shape = try? MLNShape(data: MapOverlay.routeGeoJSON(points, tones: line.tones, colours: line.colours), encoding: encoding)
            }
            feedPlanned(style)
        }

        /// Puts the planned route under the lines of the route. The style has no layer for it, so the map adds one.
        private func feedPlanned(_ style: MLNStyle) {
            var coordinates = planned.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
            let line = coordinates.count > 1 ? MLNPolylineFeature(coordinates: &coordinates, count: UInt(coordinates.count)) : nil
            if let source = style.source(withIdentifier: Self.plannedId) as? MLNShapeSource {
                source.shape = line
                return
            }
            guard let line else { return }
            let source = MLNShapeSource(identifier: Self.plannedId, shape: line)
            style.addSource(source)
            let layer = MLNLineStyleLayer(identifier: Self.plannedId, source: source)
            layer.lineColor = NSExpression(forConstantValue: UIColor(hex: scheme.theme.planned, alpha: 1))
            layer.lineOpacity = NSExpression(forConstantValue: scheme.theme.plannedOpacity)
            layer.lineWidth = NSExpression(forConstantValue: DesignTokens.Map.plannedWidth)
            layer.lineJoin = NSExpression(forConstantValue: "round")
            layer.lineCap = NSExpression(forConstantValue: "round")
            if let first = style.layers.first(where: { ($0 as? MLNForegroundStyleLayer)?.sourceIdentifier == "leveret-route" }) {
                style.insertLayer(layer, below: first)
            } else {
                style.addLayer(layer)
            }
        }

        private static let gestures: MLNCameraChangeReason = [
            .gesturePan, .gesturePinch, .gestureRotate, .gestureZoomIn, .gestureZoomOut, .gestureOneFingerZoom,
        ]

        private static let plannedId = "leveret-planned"

        /// The direction chevron. MapLibre reads a template image as a distance field and gives it the colour of the style.
        private static let chevron: UIImage? = {
            let size = DesignTokens.Map.chevronSize
            let pixels = DesignTokens.Map.chevronAlpha.flatMap { [$0, $0, $0, $0] }
            guard
                let provider = CGDataProvider(data: Data(pixels) as CFData),
                let image = CGImage(
                    width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: size * 4, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider, decode: nil,
                    shouldInterpolate: false, intent: .defaultIntent
                )
            else { return nil }
            return UIImage(cgImage: image, scale: 1, orientation: .up).withRenderingMode(.alwaysTemplate)
        }()

        /// Fits the route with 24 pt of space on each side of the free part and the north at the top.
        /// A view without a size waits for the map to load.
        private func fit(_ view: MLNMapView, duration: TimeInterval = 0) {
            guard view.bounds.width > 0, view.bounds.height > 0, let box = GeoBounds.around(points + planned, paddingDegrees: 0) else { return }
            let corners = [
                CLLocationCoordinate2D(latitude: box.south, longitude: box.west), CLLocationCoordinate2D(latitude: box.north, longitude: box.east),
            ]
            let space = LeveretMapView.padding
            view.setVisibleCoordinates(
                corners, count: UInt(corners.count),
                edgePadding: UIEdgeInsets(
                    top: insets.top + space, left: insets.leading + space, bottom: insets.bottom + space, right: insets.trailing + space
                ),
                direction: 0, duration: duration, animationTimingFunction: nil, completionHandler: nil
            )
            fitted = true
            showsWholeRoute = true
        }
    }
}

extension MapViewport {
    /// The part of a map of `size` that no control covers.
    init(size: CGSize, insets: EdgeInsets) {
        self.init(left: insets.leading, top: insets.top, right: size.width - insets.trailing, bottom: size.height - insets.bottom)
    }
}

/// What a mark on the route shows.
private enum RouteMarkKind {
    case start
    case finish
    case distance(Int)
    /// The point that the runner selected.
    case puck
}

/// The place of one mark on the route.
private final class RouteMarkAnnotation: MLNPointAnnotation {
    let kind: RouteMarkKind

    init(_ kind: RouteMarkKind, at point: GeoPoint) {
        self.kind = kind
        super.init()
        coordinate = CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }
}

/// A mark in the colours of the map theme: a disc with a ring. The start has a triangle, the finish has a square,
/// a distance mark has its number, and the puck has a halo.
private final class RouteMarkView: MLNAnnotationView {
    init(kind: RouteMarkKind, theme: DesignTokens.Map.Theme) {
        super.init(annotation: nil, reuseIdentifier: nil)
        isUserInteractionEnabled = false
        switch kind {
        case .start:
            drawEnd(fill: theme.startFill, ink: theme.startInk, shape: RouteMarkStyle.startShape)
        case .finish:
            drawEnd(fill: theme.finishFill, ink: theme.finishInk, shape: RouteMarkStyle.finishShape)
        case let .distance(number):
            drawDisc(
                diameter: RouteMarkStyle.diameter, ring: RouteMarkStyle.ring, fill: theme.distanceFill,
                ink: UIColor(hex: theme.distanceRing, alpha: theme.distanceRingOpacity)
            )
            let label = UILabel(frame: bounds)
            label.text = "\(number)"
            label.font = .systemFont(ofSize: RouteMarkStyle.numberSize, weight: .semibold)
            label.textColor = UIColor(hex: theme.distanceNumber, alpha: 1)
            label.textAlignment = .center
            label.adjustsFontSizeToFitWidth = true
            addSubview(label)
        case .puck:
            drawDisc(diameter: PuckStyle.halo, ring: 0, fill: theme.puckHalo, opacity: theme.puckHaloOpacity, ink: .clear)
            layer.zPosition = 2
            for (diameter, colour) in [(PuckStyle.ring, theme.puckRing), (PuckStyle.core, theme.puckCore)] {
                let disc = CAShapeLayer()
                let inset = (PuckStyle.halo - diameter) / 2
                disc.path = CGPath(ellipseIn: bounds.insetBy(dx: inset, dy: inset), transform: nil)
                disc.fillColor = UIColor(hex: colour, alpha: 1).cgColor
                layer.addSublayer(disc)
            }
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    private func drawDisc(diameter: CGFloat, ring: CGFloat, fill: UInt32, opacity: Double = 1, ink: UIColor) {
        frame = CGRect(x: 0, y: 0, width: diameter, height: diameter)
        backgroundColor = UIColor(hex: fill, alpha: opacity)
        layer.cornerRadius = diameter / 2
        layer.borderColor = ink.cgColor
        layer.borderWidth = ring
    }

    private func drawEnd(fill: UInt32, ink: UInt32, shape: (CGPoint) -> CGPath) {
        let inkColour = UIColor(hex: ink, alpha: 1)
        drawDisc(diameter: RouteMarkStyle.endDiameter, ring: RouteMarkStyle.endRing, fill: fill, ink: inkColour)
        layer.zPosition = 1
        let sign = CAShapeLayer()
        sign.path = shape(CGPoint(x: bounds.midX, y: bounds.midY))
        sign.fillColor = inkColour.cgColor
        layer.addSublayer(sign)
    }
}
