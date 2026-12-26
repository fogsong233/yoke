package fogsong.yoke.logic.markdown

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

internal enum class MermaidDiagramKind { FLOWCHART, STATE }
internal enum class FlowDirection { TD, TB, BT, LR, RL }

internal enum class MermaidNodeShape {
    RECT,
    ROUNDED,
    STADIUM,
    SUBROUTINE,
    CYLINDER,
    CIRCLE,
    DOUBLE_CIRCLE,
    DIAMOND,
    HEXAGON,
    PARALLELOGRAM,
    ASYMMETRIC,
    STATE_START,
    STATE_END,
}

internal enum class MermaidEdgeStyle { SOLID, DOTTED, THICK }

internal data class MermaidNode(
    val id: String,
    var label: String,
    var lines: List<String>,
    var shape: MermaidNodeShape,
    var subgraphId: String? = null,
    val order: Int,
)

internal data class MermaidEdge(
    val id: String,
    val from: String,
    val to: String,
    val label: String? = null,
    val labelLines: List<String>? = null,
    val style: MermaidEdgeStyle = MermaidEdgeStyle.SOLID,
    val arrowStart: Boolean = false,
    val arrowEnd: Boolean = true,
    val order: Int,
)

internal data class MermaidSubgraph(
    val id: String,
    val title: String,
    val parentId: String? = null,
    val nodeIds: MutableList<String> = mutableListOf(),
)

internal data class ParsedMermaid(
    val kind: MermaidDiagramKind,
    val direction: FlowDirection,
    val nodes: List<MermaidNode>,
    val edges: List<MermaidEdge>,
    val subgraphs: List<MermaidSubgraph>,
)

internal data class FlowPoint(val x: Float, val y: Float)

internal data class LayoutFlowNode(
    val node: MermaidNode,
    var x: Float,
    var y: Float,
    val width: Float,
    val height: Float,
    val lines: List<String>,
    val rank: Int,
)

internal data class LayoutFlowEdge(
    val edge: MermaidEdge,
    var points: List<FlowPoint>,
    var labelPos: FlowPoint? = null,
    val labelWidth: Float = 0f,
    val labelHeight: Float = 0f,
    val labelLines: List<String>? = null,
    val isBackEdge: Boolean = false,
    val sideExit: Int = 0,
)

internal data class LayoutFlowSubgraph(
    val subgraph: MermaidSubgraph,
    var x: Float,
    var y: Float,
    val width: Float,
    val height: Float,
)

internal data class MermaidLayout(
    val kind: MermaidDiagramKind,
    val direction: FlowDirection,
    val width: Float,
    val height: Float,
    val nodes: List<LayoutFlowNode>,
    val edges: List<LayoutFlowEdge>,
    val subgraphs: List<LayoutFlowSubgraph>,
)

internal object MermaidFlowParser {
    private val flowHeader = Regex("""^(?:flowchart|graph)\s+(TB|TD|BT|RL|LR)\b""", RegexOption.IGNORE_CASE)
    private val stateHeader = Regex("""^stateDiagram(?:-v2)?\b""", RegexOption.IGNORE_CASE)
    private val bareHeader = Regex(
        """^[ \t]*(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)[ \t]*$""",
        setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE),
    )
    private val bareBody = Regex(
        """^(?:[ \t]+.+|%%.*|subgraph\b.*|end[ \t]*|direction\s+(?:TB|TD|BT|RL|LR)[ \t]*|classDef\b.*|class\b.*|style\b.*|linkStyle\b.*|.*(?:-->|---|-\.->|==>).*)$""",
        RegexOption.IGNORE_CASE,
    )
    private val bareArrow = Regex("""-->|-\.->|==>|---""")
    private val fenceOpen = Regex("""^[ \t>]*(`{3,}|~{3,})""")
    private val fenceClose = Regex("""^[ \t>]*(`{3,}|~{3,})[ \t]*$""")

    private val nodeIdRegex = Regex("""^[\p{L}\p{N}_.-]+""")
    private val classSuffixRegex = Regex("""^[A-Za-z0-9_-]+""")
    private val brTagRegex = Regex("""<br\s*/?>""", RegexOption.IGNORE_CASE)
    private val inlineTagRegex = Regex("""</?(?:b|strong|i|em|code|small|span|u|s|sub|sup)\b[^>]*>""", RegexOption.IGNORE_CASE)
    private val hexEntityRegex = Regex("""&#x([0-9a-fA-F]+);""")
    private val decEntityRegex = Regex("""&#(\d+);""")
    private val namedEntityRegex = Regex("""&(?:lt|gt|amp|quot|apos|nbsp);""", RegexOption.IGNORE_CASE)
    private val entityBeforeSemi = Regex("""&(?:#x?[0-9a-fA-F]+|[a-zA-Z]+)$""")

    private data class ShapeDelim(val open: String, val close: String, val shape: MermaidNodeShape)
    private val shapeDelims = listOf(
        ShapeDelim("(((", ")))", MermaidNodeShape.DOUBLE_CIRCLE),
        ShapeDelim("((", "))", MermaidNodeShape.CIRCLE),
        ShapeDelim("([", "])", MermaidNodeShape.STADIUM),
        ShapeDelim("[[", "]]", MermaidNodeShape.SUBROUTINE),
        ShapeDelim("[(", ")]", MermaidNodeShape.CYLINDER),
        ShapeDelim("{{", "}}", MermaidNodeShape.HEXAGON),
        ShapeDelim("[/", "/]", MermaidNodeShape.PARALLELOGRAM),
        ShapeDelim("[\\", "\\]", MermaidNodeShape.PARALLELOGRAM),
        ShapeDelim("[/", "\\]", MermaidNodeShape.PARALLELOGRAM),
        ShapeDelim("[\\", "/]", MermaidNodeShape.PARALLELOGRAM),
        ShapeDelim("[", "]", MermaidNodeShape.RECT),
        ShapeDelim("(", ")", MermaidNodeShape.ROUNDED),
        ShapeDelim("{", "}", MermaidNodeShape.DIAMOND),
        ShapeDelim(">", "]", MermaidNodeShape.ASYMMETRIC),
    )

    private data class EdgePattern(
        val regex: Regex,
        val style: MermaidEdgeStyle,
        val arrowStart: Boolean,
        val arrowEnd: Boolean,
    )

    private val edgeTextPatterns = listOf(
        EdgePattern(Regex("""^<--\s+("[^"]*"|.+?)\s+-->"""), MermaidEdgeStyle.SOLID, true, true),
        EdgePattern(Regex("""^--\s+("[^"]*"|.+?)\s+-+>"""), MermaidEdgeStyle.SOLID, false, true),
        EdgePattern(Regex("""^--\s+("[^"]*"|.+?)\s+---*"""), MermaidEdgeStyle.SOLID, false, false),
        EdgePattern(Regex("""^<-\.\s+("[^"]*"|.+?)\s+\.->"""), MermaidEdgeStyle.DOTTED, true, true),
        EdgePattern(Regex("""^-\.\s+("[^"]*"|.+?)\s+\.-+>"""), MermaidEdgeStyle.DOTTED, false, true),
        EdgePattern(Regex("""^-\.\s+("[^"]*"|.+?)\s+\.-+"""), MermaidEdgeStyle.DOTTED, false, false),
        EdgePattern(Regex("""^<==\s+("[^"]*"|.+?)\s+==>"""), MermaidEdgeStyle.THICK, true, true),
        EdgePattern(Regex("""^==\s+("[^"]*"|.+?)\s+==+>"""), MermaidEdgeStyle.THICK, false, true),
        EdgePattern(Regex("""^==\s+("[^"]*"|.+?)\s+===*"""), MermaidEdgeStyle.THICK, false, false),
    )

    private val edgeSimplePatterns = listOf(
        EdgePattern(Regex("""^<-\.+->"""), MermaidEdgeStyle.DOTTED, true, true),
        EdgePattern(Regex("""^-\.+->"""), MermaidEdgeStyle.DOTTED, false, true),
        EdgePattern(Regex("""^-\.+-"""), MermaidEdgeStyle.DOTTED, false, false),
        EdgePattern(Regex("""^<==+>"""), MermaidEdgeStyle.THICK, true, true),
        EdgePattern(Regex("""^==+>"""), MermaidEdgeStyle.THICK, false, true),
        EdgePattern(Regex("""^===+"""), MermaidEdgeStyle.THICK, false, false),
        EdgePattern(Regex("""^<--+>"""), MermaidEdgeStyle.SOLID, true, true),
        EdgePattern(Regex("""^--+>"""), MermaidEdgeStyle.SOLID, false, true),
        EdgePattern(Regex("""^--+[ox]"""), MermaidEdgeStyle.SOLID, false, false),
        EdgePattern(Regex("""^[ox]--+[ox]"""), MermaidEdgeStyle.SOLID, false, false),
        EdgePattern(Regex("""^---+"""), MermaidEdgeStyle.SOLID, false, false),
    )

    fun detect(source: String, language: String = ""): MermaidDiagramKind? {
        val lang = language.trim().lowercase()
        val explicit = lang == "mermaid" || lang == "mmd" || lang == "flowchart"
        if (!explicit && lang.isNotEmpty()) return null
        val first = source.lineSequence()
            .map { stripComment(it).trim() }
            .firstOrNull { it.isNotEmpty() } ?: return null
        if (flowHeader.containsMatchIn(first)) return MermaidDiagramKind.FLOWCHART
        if (stateHeader.containsMatchIn(first)) return MermaidDiagramKind.STATE
        return null
    }

    fun preprocessBareFlowcharts(source: String): String {
        if (!bareHeader.containsMatchIn(source)) return source
        val lines = source.split('\n')
        val out = StringBuilder(source.length + 32)
        var fence: String? = null
        var i = 0
        while (i < lines.size) {
            val raw = lines[i].trimEnd('\r')
            if (fence != null) {
                if (i > 0) out.append('\n')
                out.append(raw)
                val close = fenceClose.find(raw)?.groupValues?.getOrNull(1)
                if (close != null && close[0] == fence[0] && close.length >= fence.length) fence = null
                i++
                continue
            }
            val open = fenceOpen.find(raw)?.groupValues?.getOrNull(1)
            if (open != null) {
                fence = open
                if (i > 0) out.append('\n')
                out.append(raw)
                i++
                continue
            }
            if (bareHeader.matches(raw)) {
                var endIdx = i
                var hasArrow = false
                var k = i + 1
                while (k < lines.size) {
                    val next = lines[k].trimEnd('\r')
                    if (next.isBlank() || !bareBody.matches(next)) break
                    if (bareArrow.containsMatchIn(next)) hasArrow = true
                    endIdx = k
                    k++
                }
                if (endIdx > i && hasArrow) {
                    if (i > 0) out.append('\n')
                    out.append("```mermaid\n")
                    for (j in i..endIdx) {
                        if (j > i) out.append('\n')
                        out.append(lines[j].trimEnd('\r'))
                    }
                    out.append("\n```")
                    i = endIdx + 1
                    continue
                }
            }
            if (i > 0) out.append('\n')
            out.append(raw)
            i++
        }
        return out.toString()
    }

    fun decodeLabel(raw: String): String {
        var s = raw.trim()
        if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
            s = s.substring(1, s.length - 1).replace("\\\"", "\"").replace("\"\"", "\"")
        } else if (s.length >= 2 && s.startsWith('`') && s.endsWith('`')) {
            s = s.substring(1, s.length - 1)
        }
        s = brTagRegex.replace(s, "\n").replace("\\n", "\n")
        s = inlineTagRegex.replace(s, "")
        s = decodeEntities(s)
        val trimmed = s.split('\n').map { it.trim() }
        val nonEmpty = trimmed.dropWhile { it.isEmpty() }.dropLastWhile { it.isEmpty() }
        return nonEmpty.joinToString("\n")
    }

    private fun decodeEntities(input: String): String {
        var s = hexEntityRegex.replace(input) { m ->
            val cp = m.groupValues[1].toIntOrNull(16)
            if (cp != null && cp in 1..0x10FFFF) String(Character.toChars(cp)) else m.value
        }
        s = decEntityRegex.replace(s) { m ->
            val cp = m.groupValues[1].toIntOrNull()
            if (cp != null && cp in 1..0x10FFFF) String(Character.toChars(cp)) else m.value
        }
        s = namedEntityRegex.replace(s) { m ->
            when (m.value.lowercase()) {
                "&lt;" -> "<"
                "&gt;" -> ">"
                "&amp;" -> "&"
                "&quot;" -> "\""
                "&apos;" -> "'"
                "&nbsp;" -> " "
                else -> m.value
            }
        }
        return s
    }

    private fun stripComment(line: String): String {
        var inQuote = false
        for (i in line.indices) {
            val ch = line[i]
            if (ch == '"' && (i == 0 || line[i - 1] != '\\')) {
                inQuote = !inQuote
            } else if (!inQuote && ch == '%' && i + 1 < line.length && line[i + 1] == '%') {
                return line.substring(0, i)
            }
        }
        return line
    }

    private fun splitStatements(line: String): List<String> {
        val out = mutableListOf<String>()
        var start = 0
        var inQuote = false
        var depth = 0
        for (i in line.indices) {
            val ch = line[i]
            if (ch == '"' && (i == 0 || line[i - 1] != '\\')) {
                inQuote = !inQuote
                continue
            }
            if (inQuote) continue
            when (ch) {
                '[', '(', '{' -> depth++
                ']', ')', '}' -> if (depth > 0) depth--
                ';' -> if (depth == 0) {
                    val before = line.substring(max(start, i - 10), i)
                    if (entityBeforeSemi.containsMatchIn(before)) continue
                    val part = line.substring(start, i).trim()
                    if (part.isNotEmpty()) out.add(part)
                    start = i + 1
                }
            }
        }
        val rest = line.substring(start).trim()
        if (rest.isNotEmpty()) out.add(rest)
        return out
    }

    fun parse(source: String): ParsedMermaid? {
        val rawLines = source.lines()
        var headerIdx = -1
        var kind: MermaidDiagramKind? = null
        var direction = FlowDirection.TD

        for (i in rawLines.indices) {
            val cleaned = stripComment(rawLines[i]).trim()
            if (cleaned.isEmpty()) continue
            val fm = flowHeader.find(cleaned)
            if (fm != null) {
                kind = MermaidDiagramKind.FLOWCHART
                direction = FlowDirection.valueOf(fm.groupValues[1].uppercase())
                headerIdx = i
                break
            }
            if (stateHeader.containsMatchIn(cleaned)) {
                kind = MermaidDiagramKind.STATE
                direction = FlowDirection.TD
                headerIdx = i
                break
            }
            return null
        }
        if (kind == null || headerIdx < 0) return null
        val rest = rawLines.drop(headerIdx + 1)
        return if (kind == MermaidDiagramKind.STATE) parseState(rest) else parseFlowchart(direction, rest)
    }

    private data class NodeTok(
        val id: String,
        val label: String?,
        val shape: MermaidNodeShape?,
        val next: Int,
    )

    private fun parseNodeToken(stmt: String, start: Int): NodeTok? {
        var pos = start
        while (pos < stmt.length && stmt[pos].isWhitespace()) pos++
        if (pos >= stmt.length) return null
        val idMatch = nodeIdRegex.find(stmt.substring(pos)) ?: return null
        val id = idMatch.value
        pos += id.length

        var label: String? = null
        var shape: MermaidNodeShape? = null
        for (delim in shapeDelims) {
            if (!stmt.startsWith(delim.open, pos)) continue
            val innerStart = pos + delim.open.length
            val found = findClosingDelim(stmt, innerStart, delim.open, delim.close)
            if (found < 0) return null
            label = decodeLabel(stmt.substring(innerStart, found))
            shape = delim.shape
            pos = found + delim.close.length
            break
        }

        if (stmt.startsWith(":::", pos)) {
            val cls = classSuffixRegex.find(stmt.substring(pos + 3))
            if (cls != null) pos += 3 + cls.value.length
        }

        return NodeTok(id, label, shape, pos)
    }

    private fun findClosingDelim(stmt: String, start: Int, open: String, close: String): Int {
        var pos = start
        while (pos < stmt.length && stmt[pos].isWhitespace()) pos++
        if (pos < stmt.length && stmt[pos] == '"') {
            pos++
            while (pos < stmt.length) {
                if (stmt[pos] == '\\') {
                    pos += 2
                    continue
                }
                if (stmt[pos] == '"') {
                    if (pos + 1 < stmt.length && stmt[pos + 1] == '"') {
                        pos += 2
                        continue
                    }
                    pos++
                    while (pos < stmt.length && stmt[pos].isWhitespace()) pos++
                    return if (stmt.startsWith(close, pos)) pos else -1
                }
                pos++
            }
            return -1
        }
        var nested = 0
        val openCh = if (open.length == 1 && open != ">") open[0] else null
        val closeCh = if (close.length == 1) close[0] else null
        for (i in start until stmt.length) {
            if (openCh != null && stmt[i] == openCh) {
                nested++
                continue
            }
            if (nested > 0 && closeCh != null && stmt[i] == closeCh) {
                nested--
                continue
            }
            if (nested == 0 && stmt.startsWith(close, i)) return i
        }
        return -1
    }

    private data class EdgeTok(
        val style: MermaidEdgeStyle,
        val arrowStart: Boolean,
        val arrowEnd: Boolean,
        val label: String?,
        val next: Int,
    )

    private fun parseEdgeToken(stmt: String, start: Int): EdgeTok? {
        var pos = start
        while (pos < stmt.length && stmt[pos].isWhitespace()) pos++
        if (pos >= stmt.length) return null
        val slice = stmt.substring(pos)

        for (pat in edgeTextPatterns) {
            val m = pat.regex.find(slice) ?: continue
            return EdgeTok(
                style = pat.style,
                arrowStart = pat.arrowStart,
                arrowEnd = pat.arrowEnd,
                label = decodeLabel(m.groupValues[1]).ifEmpty { null },
                next = pos + m.value.length,
            )
        }

        for (pat in edgeSimplePatterns) {
            val m = pat.regex.find(slice) ?: continue
            var next = pos + m.value.length
            var label: String? = null
            var look = next
            while (look < stmt.length && stmt[look].isWhitespace()) look++
            if (look < stmt.length && stmt[look] == '|') {
                val endPipe = stmt.indexOf('|', look + 1)
                if (endPipe > look) {
                    label = decodeLabel(stmt.substring(look + 1, endPipe)).ifEmpty { null }
                    next = endPipe + 1
                }
            }
            return EdgeTok(pat.style, pat.arrowStart, pat.arrowEnd, label, next)
        }
        return null
    }

    private fun parseNodeGroup(stmt: String, start: Int): Pair<List<NodeTok>, Int> {
        val tokens = mutableListOf<NodeTok>()
        val first = parseNodeToken(stmt, start) ?: return tokens to start
        tokens.add(first)
        var pos = first.next
        while (pos < stmt.length) {
            var look = pos
            while (look < stmt.length && stmt[look].isWhitespace()) look++
            if (look >= stmt.length || stmt[look] != '&') break
            val another = parseNodeToken(stmt, look + 1) ?: break
            tokens.add(another)
            pos = another.next
        }
        return tokens to pos
    }

    private val directionLine = Regex("""^direction\s+(TB|TD|BT|RL|LR)\b""", RegexOption.IGNORE_CASE)
    private val ignoredDirective = Regex("""^(?:classDef|class|style|linkStyle|click|accTitle|accDescr)\b""", RegexOption.IGNORE_CASE)
    private val subgraphHeader = Regex("""^subgraph\s+(.+)$""", RegexOption.IGNORE_CASE)
    private val subgraphBracket = Regex("""^([A-Za-z0-9_.-]+)\s*\[(.+)]$""")

    private fun parseFlowchart(direction: FlowDirection, rawLines: List<String>): ParsedMermaid? {
        val nodes = LinkedHashMap<String, MermaidNode>()
        val edges = mutableListOf<MermaidEdge>()
        val subgraphs = mutableListOf<MermaidSubgraph>()
        val stack = ArrayDeque<MermaidSubgraph>()
        var nodeOrder = 0
        var edgeOrder = 0
        var sgSeq = 0

        fun upsert(tok: NodeTok): MermaidNode {
            val activeSub = stack.lastOrNull()?.id
            val existing = nodes[tok.id]
            if (existing != null) {
                if (tok.label != null) {
                    existing.label = tok.label.ifEmpty { tok.id }
                    existing.lines = existing.label.split('\n')
                }
                if (tok.shape != null) existing.shape = tok.shape
                if (activeSub != null && existing.subgraphId == null) {
                    existing.subgraphId = activeSub
                    stack.last().nodeIds.add(tok.id)
                }
                return existing
            }
            val label = tok.label?.ifEmpty { null } ?: tok.id
            val created = MermaidNode(
                id = tok.id,
                label = label,
                lines = label.split('\n'),
                shape = tok.shape ?: MermaidNodeShape.RECT,
                subgraphId = activeSub,
                order = nodeOrder++,
            )
            nodes[tok.id] = created
            if (activeSub != null) stack.last().nodeIds.add(tok.id)
            return created
        }

        for (rawLine in rawLines) {
            val noComment = stripComment(rawLine).trim()
            if (noComment.isEmpty()) continue
            for (stmt in splitStatements(noComment)) {
                if (stmt.isEmpty()) continue
                if (directionLine.containsMatchIn(stmt) || ignoredDirective.containsMatchIn(stmt)) continue
                val sub = subgraphHeader.find(stmt)
                if (sub != null) {
                    val rest = sub.groupValues[1].trim()
                    val bracket = subgraphBracket.find(rest)
                    val id = bracket?.groupValues?.get(1) ?: "sg_${sgSeq++}"
                    val title = decodeLabel(bracket?.groupValues?.get(2) ?: rest).ifEmpty { id }
                    val sg = MermaidSubgraph(id, title, stack.lastOrNull()?.id)
                    subgraphs.add(sg)
                    stack.addLast(sg)
                    continue
                }
                if (stmt.equals("end", ignoreCase = true)) {
                    if (stack.isNotEmpty()) stack.removeLast()
                    continue
                }

                val (firstToks, nextPos) = parseNodeGroup(stmt, 0)
                if (firstToks.isEmpty()) continue
                var leftNodes = firstToks.map(::upsert)
                var pos = nextPos
                while (pos < stmt.length) {
                    val edgeTok = parseEdgeToken(stmt, pos) ?: break
                    val (rightToks, afterRight) = parseNodeGroup(stmt, edgeTok.next)
                    if (rightToks.isEmpty()) break
                    val rightNodes = rightToks.map(::upsert)
                    for (u in leftNodes) {
                        for (v in rightNodes) {
                            edges.add(
                                MermaidEdge(
                                    id = "e_${edgeOrder}",
                                    from = u.id,
                                    to = v.id,
                                    label = edgeTok.label,
                                    labelLines = edgeTok.label?.split('\n'),
                                    style = edgeTok.style,
                                    arrowStart = edgeTok.arrowStart,
                                    arrowEnd = edgeTok.arrowEnd,
                                    order = edgeOrder++,
                                ),
                            )
                        }
                    }
                    leftNodes = rightNodes
                    pos = afterRight
                }
            }
        }

        if (nodes.isEmpty()) return null
        return ParsedMermaid(
            kind = MermaidDiagramKind.FLOWCHART,
            direction = direction,
            nodes = nodes.values.toList(),
            edges = edges,
            subgraphs = subgraphs.filter { it.nodeIds.isNotEmpty() },
        )
    }

    private val stateComposite = Regex("""^state\s+(?:"([^"]+)"\s+as\s+)?([A-Za-z0-9_.-]+)\s*\{$""", RegexOption.IGNORE_CASE)
    private val stateAlias = Regex("""^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$""", RegexOption.IGNORE_CASE)
    private val stateTransition = Regex("""^(\[\*]|[\p{L}\p{N}_.-]+)\s*-->\s*(\[\*]|[\p{L}\p{N}_.-]+)(?:\s*:\s*(.+))?$""")
    private val stateDesc = Regex("""^([\p{L}\p{N}_.-]+)\s*:\s*(.+)$""")

    private fun parseState(rawLines: List<String>): ParsedMermaid? {
        var direction = FlowDirection.TD
        val nodes = LinkedHashMap<String, MermaidNode>()
        val edges = mutableListOf<MermaidEdge>()
        val subgraphs = mutableListOf<MermaidSubgraph>()
        val stack = ArrayDeque<MermaidSubgraph>()
        var nodeOrder = 0
        var edgeOrder = 0
        var startCount = 0
        var endCount = 0

        fun ensureState(rawId: String, asTarget: Boolean, label: String? = null): MermaidNode {
            var id = rawId.trim()
            var shape = MermaidNodeShape.ROUNDED
            var text = label
            if (id == "[*]") {
                id = if (asTarget) "__end_${endCount++}" else "__start_${startCount++}"
                shape = if (asTarget) MermaidNodeShape.STATE_END else MermaidNodeShape.STATE_START
                text = ""
            }
            val activeSub = stack.lastOrNull()?.id
            val existing = nodes[id]
            if (existing != null) {
                if (!text.isNullOrEmpty()) {
                    existing.label = text
                    existing.lines = text.split('\n')
                }
                if (activeSub != null && existing.subgraphId == null) {
                    existing.subgraphId = activeSub
                    stack.last().nodeIds.add(id)
                }
                return existing
            }
            val resolved = text ?: id
            val created = MermaidNode(
                id = id,
                label = resolved,
                lines = if (resolved.isEmpty()) emptyList() else resolved.split('\n'),
                shape = shape,
                subgraphId = activeSub,
                order = nodeOrder++,
            )
            nodes[id] = created
            if (activeSub != null) stack.last().nodeIds.add(id)
            return created
        }

        for (rawLine in rawLines) {
            val cleaned = stripComment(rawLine).trim()
            if (cleaned.isEmpty()) continue
            val dirMatch = directionLine.find(cleaned)
            if (dirMatch != null) {
                direction = FlowDirection.valueOf(dirMatch.groupValues[1].uppercase())
                continue
            }
            if (cleaned.startsWith("note ", ignoreCase = true)) continue
            if (cleaned == "}") {
                if (stack.isNotEmpty()) stack.removeLast()
                continue
            }
            val compMatch = stateComposite.find(cleaned)
            if (compMatch != null) {
                val id = compMatch.groupValues[2]
                val title = decodeLabel(compMatch.groupValues[1].ifEmpty { id })
                val sg = MermaidSubgraph(id, title, stack.lastOrNull()?.id)
                subgraphs.add(sg)
                stack.addLast(sg)
                continue
            }
            val aliasMatch = stateAlias.find(cleaned)
            if (aliasMatch != null) {
                ensureState(aliasMatch.groupValues[2], false, decodeLabel(aliasMatch.groupValues[1]))
                continue
            }
            val transMatch = stateTransition.find(cleaned)
            if (transMatch != null) {
                val from = ensureState(transMatch.groupValues[1], false)
                val to = ensureState(transMatch.groupValues[2], true)
                val lbl = transMatch.groupValues[3].takeIf { it.isNotBlank() }?.let(::decodeLabel)?.ifEmpty { null }
                edges.add(
                    MermaidEdge(
                        id = "e_${edgeOrder}",
                        from = from.id,
                        to = to.id,
                        label = lbl,
                        labelLines = lbl?.split('\n'),
                        order = edgeOrder++,
                    ),
                )
                continue
            }
            val descMatch = stateDesc.find(cleaned)
            if (descMatch != null) {
                val id = descMatch.groupValues[1]
                val extra = decodeLabel(descMatch.groupValues[2])
                val existing = nodes[id]
                if (existing != null) {
                    val next = if (existing.label == existing.id) "${existing.id}\n$extra" else "${existing.label}\n$extra"
                    existing.label = next
                    existing.lines = next.split('\n')
                } else {
                    ensureState(id, false, "$id\n$extra")
                }
            }
        }

        if (nodes.isEmpty()) return null
        return ParsedMermaid(
            kind = MermaidDiagramKind.STATE,
            direction = direction,
            nodes = nodes.values.toList(),
            edges = edges,
            subgraphs = subgraphs.filter { it.nodeIds.isNotEmpty() },
        )
    }

    // ---- Sugiyama layered DAG layout (in logical px/dp units) ----

    private data class LayerItem(
        val id: String,
        val isDummy: Boolean,
        val width: Float,
        val height: Float,
        val rank: Int,
        val order: Float,
        var x: Float = 0f,
        var y: Float = 0f,
    )

    fun estimateWidth(text: String, fontSize: Float, bold: Boolean): Float {
        var units = 0f
        for (ch in text) {
            units += when {
                isWideChar(ch) -> 1.02f
                ch == ' ' -> 0.30f
                ch in "ilI1.,:;|!/'`" -> 0.34f
                ch in "mwMW@#%&" -> 0.84f
                else -> 0.58f
            }
        }
        return ceil(units * fontSize * if (bold) 1.04f else 1f)
    }

    private fun isWideChar(ch: Char): Boolean {
        val c = ch.code
        return c in 0x1100..0x115F || c in 0x2E80..0x303E || c in 0x3041..0x33FF ||
            c in 0x3400..0x4DBF || c in 0x4E00..0xA4CF || c in 0xAC00..0xD7A3 ||
            c in 0xF900..0xFAFF || c in 0xFE10..0xFE6F || c in 0xFF00..0xFF60 || c in 0xFFE0..0xFFE6
    }

    private fun wrapLines(
        lines: List<String>,
        maxWidth: Float,
        titleSize: Float,
        detailSize: Float,
        measure: (String, Float, Boolean) -> Float,
    ): List<String> {
        val out = mutableListOf<String>()
        for (idx in lines.indices) {
            val raw = lines[idx]
            val bold = idx == 0
            val size = if (idx == 0) titleSize else detailSize
            if (measure(raw, size, bold) <= maxWidth) {
                out.add(raw)
                continue
            }
            var cur = ""
            for (ch in raw) {
                val next = cur + ch
                if (cur.isNotEmpty() && measure(next, size, bold) > maxWidth) {
                    val space = cur.lastIndexOf(' ')
                    if (space > cur.length * 0.45f) {
                        out.add(cur.substring(0, space).trimEnd())
                        cur = cur.substring(space + 1) + ch
                    } else {
                        out.add(cur.trimEnd())
                        cur = if (ch == ' ') "" else ch.toString()
                    }
                } else {
                    cur = next
                }
            }
            if (cur.isNotBlank()) out.add(cur.trim())
        }
        return out
    }

    fun layout(
        parsed: ParsedMermaid,
        maxNodeTextWidth: Float = 260f,
        titleSize: Float = 13f,
        detailSize: Float = 11.5f,
        edgeLabelSize: Float = 11f,
        measure: (text: String, fontSize: Float, bold: Boolean) -> Float = ::estimateWidth,
    ): MermaidLayout {
        val horizontal = parsed.direction == FlowDirection.LR || parsed.direction == FlowDirection.RL
        val reverseAxis = parsed.direction == FlowDirection.BT || parsed.direction == FlowDirection.RL

        data class MeasuredNode(val width: Float, val height: Float, val lines: List<String>)
        val measuredNodes = HashMap<String, MeasuredNode>()
        val lineH = titleSize * 1.46f

        for (node in parsed.nodes) {
            if (node.shape == MermaidNodeShape.STATE_START) {
                measuredNodes[node.id] = MeasuredNode(18f, 18f, emptyList())
                continue
            }
            if (node.shape == MermaidNodeShape.STATE_END) {
                measuredNodes[node.id] = MeasuredNode(22f, 22f, emptyList())
                continue
            }
            val maxW = if (node.shape == MermaidNodeShape.DIAMOND) min(180f, maxNodeTextWidth) else maxNodeTextWidth
            val wrapped = wrapLines(node.lines.ifEmpty { listOf(node.id) }, maxW, titleSize, detailSize, measure)
            var maxLineW = 0f
            wrapped.forEachIndexed { idx, line ->
                val w = measure(line, if (idx == 0) titleSize else detailSize, idx == 0)
                if (w > maxLineW) maxLineW = w
            }
            val textH = wrapped.size * lineH + if (wrapped.size > 1) 3f else 0f
            val (w, h) = when (node.shape) {
                MermaidNodeShape.DIAMOND -> max(116f, ceil(maxLineW * 1.68f + 34f)) to max(62f, ceil(textH * 1.92f + 24f))
                MermaidNodeShape.CIRCLE, MermaidNodeShape.DOUBLE_CIRCLE -> {
                    val d = max(54f, ceil(hypot(maxLineW, textH) + 24f))
                    d to d
                }
                MermaidNodeShape.HEXAGON, MermaidNodeShape.SUBROUTINE, MermaidNodeShape.PARALLELOGRAM ->
                    max(114f, maxLineW + 46f) to max(44f, textH + 20f)
                MermaidNodeShape.CYLINDER -> max(108f, maxLineW + 36f) to max(52f, textH + 28f)
                else -> max(104f, maxLineW + 34f) to max(42f, textH + 20f)
            }
            measuredNodes[node.id] = MeasuredNode(w, h, wrapped)
        }

        data class MeasuredLabel(val lines: List<String>, val width: Float, val height: Float)
        val edgeLabels = parsed.edges.map { edge ->
            val rawLines = edge.labelLines
            if (rawLines.isNullOrEmpty()) null
            else {
                val lines = wrapLines(rawLines, 170f, edgeLabelSize, edgeLabelSize) { t, _, _ ->
                    measure(t, edgeLabelSize, false)
                }
                val maxW = lines.maxOf { measure(it, edgeLabelSize, false) }
                MeasuredLabel(lines, maxW + 16f, lines.size * (edgeLabelSize * 1.38f) + 8f)
            }
        }

        // Cycle detection (DFS)
        val adj = HashMap<String, MutableList<Int>>()
        parsed.nodes.forEach { adj[it.id] = mutableListOf() }
        parsed.edges.forEachIndexed { idx, e -> adj[e.from]?.add(idx) }

        val visited = HashSet<String>()
        val visiting = HashSet<String>()
        val backEdges = HashSet<Int>()

        fun dfs(id: String) {
            visited.add(id)
            visiting.add(id)
            for (edgeIdx in adj[id].orEmpty()) {
                val target = parsed.edges[edgeIdx].to
                if (target == id || target in visiting) backEdges.add(edgeIdx)
                else if (target !in visited) dfs(target)
            }
            visiting.remove(id)
        }
        parsed.nodes.forEach { if (it.id !in visited) dfs(it.id) }

        // Longest-path layering
        val rank = HashMap<String, Int>()
        val inCount = HashMap<String, Int>()
        val forwardOut = HashMap<String, MutableList<String>>()
        parsed.nodes.forEach {
            rank[it.id] = 0
            inCount[it.id] = 0
            forwardOut[it.id] = mutableListOf()
        }
        parsed.edges.forEachIndexed { idx, e ->
            if (idx in backEdges) return@forEachIndexed
            forwardOut[e.from]?.add(e.to)
            inCount[e.to] = (inCount[e.to] ?: 0) + 1
        }
        val queue = ArrayDeque<String>()
        parsed.nodes.forEach { if ((inCount[it.id] ?: 0) == 0) queue.addLast(it.id) }
        while (queue.isNotEmpty()) {
            val u = queue.removeFirst()
            val ru = rank[u] ?: 0
            for (v in forwardOut[u].orEmpty()) {
                if ((rank[v] ?: 0) < ru + 1) rank[v] = ru + 1
                val rem = (inCount[v] ?: 1) - 1
                inCount[v] = rem
                if (rem == 0) queue.addLast(v)
            }
        }
        for (n in parsed.nodes) {
            val hasIn = parsed.edges.withIndex().any { (i, e) -> i !in backEdges && e.to == n.id }
            val outs = forwardOut[n.id].orEmpty()
            if (!hasIn && outs.isNotEmpty()) {
                val minChild = outs.minOf { rank[it] ?: 0 }
                if (minChild > 1) rank[n.id] = minChild - 1
            }
        }

        val maxRank = rank.values.maxOrNull() ?: 0
        val layers = List(maxRank + 1) { mutableListOf<LayerItem>() }
        val itemById = HashMap<String, LayerItem>()

        for (node in parsed.nodes) {
            val r = rank[node.id] ?: 0
            val m = measuredNodes[node.id]!!
            val item = LayerItem(
                id = node.id,
                isDummy = false,
                width = if (horizontal) m.height else m.width,
                height = if (horizontal) m.width else m.height,
                rank = r,
                order = node.order.toFloat(),
            )
            layers[r].add(item)
            itemById[node.id] = item
        }

        val edgeChains = HashMap<Int, List<LayerItem>>()
        val dummyLabelRank = HashMap<Int, Int>()
        parsed.edges.forEachIndexed { idx, edge ->
            if (idx in backEdges) return@forEachIndexed
            val rFrom = rank[edge.from] ?: 0
            val rTo = rank[edge.to] ?: 0
            if (rTo - rFrom <= 1) return@forEachIndexed
            val chain = mutableListOf<LayerItem>()
            val midRank = rFrom + (rTo - rFrom) / 2
            val lbl = edgeLabels[idx]
            if (lbl != null) dummyLabelRank[idx] = midRank
            for (r in (rFrom + 1) until rTo) {
                val holdsLabel = lbl != null && r == midRank
                val crossSpan = if (holdsLabel) (if (horizontal) lbl!!.height + 14f else lbl!!.width + 18f) else 24f
                val mainSpan = if (holdsLabel) (if (horizontal) lbl!!.width + 10f else lbl!!.height + 8f) else 10f
                val dummy = LayerItem(
                    id = "__dummy_${idx}_$r",
                    isDummy = true,
                    width = crossSpan,
                    height = mainSpan,
                    rank = r,
                    order = edge.order - 0.5f,
                )
                layers[r].add(dummy)
                itemById[dummy.id] = dummy
                chain.add(dummy)
            }
            edgeChains[idx] = chain
        }

        val downNeighbors = HashMap<String, MutableList<String>>()
        val upNeighbors = HashMap<String, MutableList<String>>()
        layers.forEach { layer ->
            layer.forEach {
                downNeighbors[it.id] = mutableListOf()
                upNeighbors[it.id] = mutableListOf()
            }
        }
        parsed.edges.forEachIndexed { idx, edge ->
            if (idx in backEdges) return@forEachIndexed
            val chain = edgeChains[idx].orEmpty()
            val seq = buildList {
                add(edge.from)
                chain.forEach { add(it.id) }
                add(edge.to)
            }
            for (i in 0 until seq.lastIndex) {
                downNeighbors[seq[i]]?.add(seq[i + 1])
                upNeighbors[seq[i + 1]]?.add(seq[i])
            }
        }

        layers.forEach { it.sortBy { item -> item.order } }
        repeat(4) {
            for (r in 1 until layers.size) {
                val prevPos = layers[r - 1].withIndex().associate { it.value.id to it.index }
                layers[r].sortWith { a, b ->
                    val sa = upNeighbors[a.id].orEmpty().takeIf { it.isNotEmpty() }
                        ?.map { (prevPos[it] ?: 0).toFloat() }?.average()?.toFloat() ?: a.order
                    val sb = upNeighbors[b.id].orEmpty().takeIf { it.isNotEmpty() }
                        ?.map { (prevPos[it] ?: 0).toFloat() }?.average()?.toFloat() ?: b.order
                    val d = sa - sb
                    if (abs(d) > 1e-4f) d.compareTo(0f) else a.order.compareTo(b.order)
                }
            }
            for (r in layers.size - 2 downTo 0) {
                val nextPos = layers[r + 1].withIndex().associate { it.value.id to it.index }
                layers[r].sortWith { a, b ->
                    val sa = downNeighbors[a.id].orEmpty().takeIf { it.isNotEmpty() }
                        ?.map { (nextPos[it] ?: 0).toFloat() }?.average()?.toFloat() ?: a.order
                    val sb = downNeighbors[b.id].orEmpty().takeIf { it.isNotEmpty() }
                        ?.map { (nextPos[it] ?: 0).toFloat() }?.average()?.toFloat() ?: b.order
                    val d = sa - sb
                    if (abs(d) > 1e-4f) d.compareTo(0f) else a.order.compareTo(b.order)
                }
            }
        }

        val gapCross = if (horizontal) 28f else 34f
        val rankHasLabel = BooleanArray(layers.size)
        parsed.edges.forEachIndexed { idx, edge ->
            if (idx in backEdges || edgeLabels[idx] == null) return@forEachIndexed
            val rFrom = rank[edge.from] ?: 0
            val rTo = rank[edge.to] ?: 0
            if (rTo - rFrom == 1) rankHasLabel[rFrom] = true
        }

        val layerHeights = layers.map { l -> l.maxOfOrNull { it.height } ?: 0f }
        val layerWidths = layers.map { l ->
            l.indices.fold(0f) { acc, i -> acc + l[i].width + if (i > 0) gapCross else 0f }
        }
        val maxLayerW = layerWidths.maxOrNull() ?: 0f

        var cursorMain = 0f
        for (r in layers.indices) {
            val layer = layers[r]
            var cursorCross = (maxLayerW - layerWidths[r]) / 2f
            val centerMain = cursorMain + layerHeights[r] / 2f
            for (item in layer) {
                item.x = cursorCross + item.width / 2f
                item.y = centerMain
                cursorCross += item.width + gapCross
            }
            val gapMain = if (rankHasLabel[r]) (if (horizontal) 70f else 58f) else (if (horizontal) 46f else 38f)
            cursorMain += layerHeights[r] + if (r < layers.lastIndex) gapMain else 0f
        }
        val totalMain = cursorMain

        fun toScreen(cross: Float, main: Float): FlowPoint {
            val m = if (reverseAxis) totalMain - main else main
            return if (horizontal) FlowPoint(m, cross) else FlowPoint(cross, m)
        }

        val layoutNodes = mutableListOf<LayoutFlowNode>()
        val layoutNodeMap = HashMap<String, LayoutFlowNode>()
        for (node in parsed.nodes) {
            val item = itemById[node.id]!!
            val m = measuredNodes[node.id]!!
            val center = toScreen(item.x, item.y)
            val ln = LayoutFlowNode(node, center.x, center.y, m.width, m.height, m.lines, item.rank)
            layoutNodes.add(ln)
            layoutNodeMap[node.id] = ln
        }

        val layoutSubgraphs = mutableListOf<LayoutFlowSubgraph>()
        for (i in parsed.subgraphs.lastIndex downTo 0) {
            val sg = parsed.subgraphs[i]
            var minX = Float.POSITIVE_INFINITY
            var minY = Float.POSITIVE_INFINITY
            var maxX = Float.NEGATIVE_INFINITY
            var maxY = Float.NEGATIVE_INFINITY
            for (nid in sg.nodeIds) {
                val ln = layoutNodeMap[nid] ?: continue
                minX = min(minX, ln.x - ln.width / 2f)
                minY = min(minY, ln.y - ln.height / 2f)
                maxX = max(maxX, ln.x + ln.width / 2f)
                maxY = max(maxY, ln.y + ln.height / 2f)
            }
            for (child in layoutSubgraphs) {
                if (child.subgraph.parentId != sg.id) continue
                minX = min(minX, child.x)
                minY = min(minY, child.y)
                maxX = max(maxX, child.x + child.width)
                maxY = max(maxY, child.y + child.height)
            }
            if (!minX.isFinite()) continue
            layoutSubgraphs.add(
                LayoutFlowSubgraph(
                    subgraph = sg,
                    x = minX - 14f,
                    y = minY - 28f,
                    width = (maxX - minX) + 28f,
                    height = (maxY - minY) + 42f,
                ),
            )
        }
        layoutSubgraphs.reverse()

        // Port distribution
        val outByNode = HashMap<String, MutableList<Int>>()
        val inByNode = HashMap<String, MutableList<Int>>()
        parsed.edges.forEachIndexed { idx, edge ->
            if (idx in backEdges) return@forEachIndexed
            outByNode.getOrPut(edge.from) { mutableListOf() }.add(idx)
            inByNode.getOrPut(edge.to) { mutableListOf() }.add(idx)
        }

        fun targetCross(edgeIdx: Int, fromEnd: Boolean): Float {
            val edge = parsed.edges[edgeIdx]
            val chain = edgeChains[edgeIdx]
            val refId = if (fromEnd) (chain?.firstOrNull()?.id ?: edge.to) else (chain?.lastOrNull()?.id ?: edge.from)
            return itemById[refId]?.x ?: 0f
        }
        outByNode.values.forEach { list -> list.sortBy { targetCross(it, true) } }
        inByNode.values.forEach { list -> list.sortBy { targetCross(it, false) } }

        fun exitPort(ln: LayoutFlowNode, edgeIdx: Int): Pair<FlowPoint, Int> {
            val list = outByNode[ln.node.id] ?: listOf(edgeIdx)
            val slot = max(0, list.indexOf(edgeIdx))
            val count = list.size
            val dxCross = targetCross(edgeIdx, true) - itemById[ln.node.id]!!.x

            if (ln.node.shape == MermaidNodeShape.DIAMOND && count >= 2) {
                if (!horizontal) {
                    if (dxCross < -16f) return FlowPoint(ln.x - ln.width / 2f, ln.y) to -1
                    if (dxCross > 16f) return FlowPoint(ln.x + ln.width / 2f, ln.y) to 1
                } else {
                    if (dxCross < -16f) return FlowPoint(ln.x, ln.y - ln.height / 2f) to -1
                    if (dxCross > 16f) return FlowPoint(ln.x, ln.y + ln.height / 2f) to 1
                }
            }
            val offset = if (count == 1) 0f else {
                ((slot.toFloat() / (count - 1)) - 0.5f) * min(if (horizontal) ln.height else ln.width, 140f) * 0.52f
            }
            return if (!horizontal) {
                val y = if (reverseAxis) ln.y - ln.height / 2f else ln.y + ln.height / 2f
                FlowPoint(ln.x + offset, y) to 0
            } else {
                val x = if (reverseAxis) ln.x - ln.width / 2f else ln.x + ln.width / 2f
                FlowPoint(x, ln.y + offset) to 0
            }
        }

        fun entryPort(ln: LayoutFlowNode, edgeIdx: Int): FlowPoint {
            val list = inByNode[ln.node.id] ?: listOf(edgeIdx)
            val slot = max(0, list.indexOf(edgeIdx))
            val count = list.size
            val offset = if (count == 1) 0f else {
                ((slot.toFloat() / (count - 1)) - 0.5f) * min(if (horizontal) ln.height else ln.width, 140f) * 0.52f
            }
            return if (!horizontal) {
                val y = if (reverseAxis) ln.y + ln.height / 2f else ln.y - ln.height / 2f
                FlowPoint(ln.x + offset, y)
            } else {
                val x = if (reverseAxis) ln.x + ln.width / 2f else ln.x - ln.width / 2f
                FlowPoint(x, ln.y + offset)
            }
        }

        var boundsMaxX = max(
            layoutNodes.maxOfOrNull { it.x + it.width / 2f } ?: 0f,
            layoutSubgraphs.maxOfOrNull { it.x + it.width } ?: 0f,
        )
        var boundsMaxY = max(
            layoutNodes.maxOfOrNull { it.y + it.height / 2f } ?: 0f,
            layoutSubgraphs.maxOfOrNull { it.y + it.height } ?: 0f,
        )
        var backLane = 0

        val layoutEdges = mutableListOf<LayoutFlowEdge>()
        parsed.edges.forEachIndexed { idx, edge ->
            val fromNode = layoutNodeMap[edge.from] ?: return@forEachIndexed
            val toNode = layoutNodeMap[edge.to] ?: return@forEachIndexed
            val lbl = edgeLabels[idx]

            if (idx in backEdges) {
                val laneOffset = 30f + (backLane++) * 26f
                val points: List<FlowPoint>
                var labelPos: FlowPoint? = null
                if (!horizontal) {
                    val laneX = boundsMaxX + laneOffset
                    val p0 = FlowPoint(fromNode.x + fromNode.width / 2f, fromNode.y)
                    val p3 = FlowPoint(toNode.x + toNode.width / 2f, toNode.y)
                    points = listOf(p0, FlowPoint(laneX, p0.y), FlowPoint(laneX, p3.y), p3)
                    if (lbl != null) labelPos = FlowPoint(laneX, (p0.y + p3.y) / 2f)
                    boundsMaxX = max(boundsMaxX, laneX + (lbl?.width?.div(2f)?.plus(8f) ?: 10f))
                } else {
                    val laneY = boundsMaxY + laneOffset
                    val p0 = FlowPoint(fromNode.x, fromNode.y + fromNode.height / 2f)
                    val p3 = FlowPoint(toNode.x, toNode.y + toNode.height / 2f)
                    points = listOf(p0, FlowPoint(p0.x, laneY), FlowPoint(p3.x, laneY), p3)
                    if (lbl != null) labelPos = FlowPoint((p0.x + p3.x) / 2f, laneY)
                    boundsMaxY = max(boundsMaxY, laneY + (lbl?.height?.div(2f)?.plus(8f) ?: 10f))
                }
                layoutEdges.add(
                    LayoutFlowEdge(
                        edge = edge,
                        points = points,
                        labelPos = labelPos,
                        labelWidth = lbl?.width ?: 0f,
                        labelHeight = lbl?.height ?: 0f,
                        labelLines = lbl?.lines,
                        isBackEdge = true,
                    ),
                )
                return@forEachIndexed
            }

            val (startPt, sideExit) = exitPort(fromNode, idx)
            val endPt = entryPort(toNode, idx)
            val chain = edgeChains[idx].orEmpty()
            val midPts = chain.map { toScreen(it.x, it.y) }
            val points = buildList {
                add(startPt)
                addAll(midPts)
                add(endPt)
            }
            var labelPos: FlowPoint? = null
            if (lbl != null) {
                val lr = dummyLabelRank[idx]
                if (lr != null && chain.isNotEmpty()) {
                    val holder = chain.firstOrNull { it.rank == lr } ?: chain.first()
                    labelPos = toScreen(holder.x, holder.y)
                } else if (sideExit != 0) {
                    labelPos = if (!horizontal) {
                        val fromEdge = if (reverseAxis) fromNode.y - fromNode.height / 2f else fromNode.y + fromNode.height / 2f
                        FlowPoint(endPt.x, (fromEdge + endPt.y) / 2f)
                    } else {
                        val fromEdge = if (reverseAxis) fromNode.x - fromNode.width / 2f else fromNode.x + fromNode.width / 2f
                        FlowPoint((fromEdge + endPt.x) / 2f, endPt.y)
                    }
                } else {
                    labelPos = cubicMidpoint(startPt, endPt, horizontal, sideExit)
                }
            }
            layoutEdges.add(
                LayoutFlowEdge(
                    edge = edge,
                    points = points,
                    labelPos = labelPos,
                    labelWidth = lbl?.width ?: 0f,
                    labelHeight = lbl?.height ?: 0f,
                    labelLines = lbl?.lines,
                    isBackEdge = false,
                    sideExit = sideExit,
                ),
            )
        }

        // Normalize viewport bounds with outer padding
        var minX = Float.POSITIVE_INFINITY
        var minY = Float.POSITIVE_INFINITY
        var maxX = Float.NEGATIVE_INFINITY
        var maxY = Float.NEGATIVE_INFINITY
        fun include(x: Float, y: Float, w: Float, h: Float) {
            minX = min(minX, x)
            minY = min(minY, y)
            maxX = max(maxX, x + w)
            maxY = max(maxY, y + h)
        }
        layoutNodes.forEach { include(it.x - it.width / 2f, it.y - it.height / 2f, it.width, it.height) }
        layoutSubgraphs.forEach { include(it.x, it.y, it.width, it.height) }
        layoutEdges.forEach { e ->
            e.points.forEach { include(it.x - 4f, it.y - 4f, 8f, 8f) }
            e.labelPos?.let { p ->
                include(p.x - e.labelWidth / 2f, p.y - e.labelHeight / 2f, e.labelWidth, e.labelHeight)
            }
        }
        if (!minX.isFinite()) {
            minX = 0f; minY = 0f; maxX = 180f; maxY = 80f
        }
        val pad = 18f
        val sx = pad - minX
        val sy = pad - minY
        layoutNodes.forEach { it.x += sx; it.y += sy }
        layoutSubgraphs.forEach { it.x += sx; it.y += sy }
        layoutEdges.forEach { e ->
            e.points = e.points.map { FlowPoint(it.x + sx, it.y + sy) }
            e.labelPos = e.labelPos?.let { FlowPoint(it.x + sx, it.y + sy) }
        }

        return MermaidLayout(
            kind = parsed.kind,
            direction = parsed.direction,
            width = ceil((maxX - minX) + pad * 2f),
            height = ceil((maxY - minY) + pad * 2f),
            nodes = layoutNodes,
            edges = layoutEdges,
            subgraphs = layoutSubgraphs,
        )
    }

    private fun cubicMidpoint(a: FlowPoint, b: FlowPoint, horizontal: Boolean, sideExit: Int): FlowPoint {
        return if (!horizontal) {
            val dy = (b.y - a.y) * 0.5f
            val c1 = if (sideExit != 0) FlowPoint(b.x, a.y) else FlowPoint(a.x, a.y + dy)
            val c2 = FlowPoint(b.x, b.y - dy)
            FlowPoint(
                0.125f * a.x + 0.375f * c1.x + 0.375f * c2.x + 0.125f * b.x,
                0.125f * a.y + 0.375f * c1.y + 0.375f * c2.y + 0.125f * b.y,
            )
        } else {
            val dx = (b.x - a.x) * 0.5f
            val c1 = if (sideExit != 0) FlowPoint(a.x, b.y) else FlowPoint(a.x + dx, a.y)
            val c2 = FlowPoint(b.x - dx, b.y)
            FlowPoint(
                0.125f * a.x + 0.375f * c1.x + 0.375f * c2.x + 0.125f * b.x,
                0.125f * a.y + 0.375f * c1.y + 0.375f * c2.y + 0.125f * b.y,
            )
        }
    }
}
