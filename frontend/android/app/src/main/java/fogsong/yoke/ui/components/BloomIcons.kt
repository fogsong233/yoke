package fogsong.yoke.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import fogsong.yoke.ui.theme.LocalBloomColors
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * 12-point scalloped star polygon matching Web Bloom's `.bloom-colors button[aria-pressed="true"] span`.
 */
internal object BloomScallopedBadgeShape : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val cx = size.width / 2f
        val cy = size.height / 2f
        val rOuter = minOf(cx, cy)
        val rInner = rOuter * 0.80f
        val steps = 24
        val path = Path()
        for (i in 0 until steps) {
            val angle = -PI / 2.0 + i * (2.0 * PI / steps)
            val r = if (i % 2 == 0) rOuter else rInner
            val x = cx + (r * cos(angle)).toFloat()
            val y = cy + (r * sin(angle)).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        path.close()
        return Outline.Generic(path)
    }
}

/**
 * Path registry used by the Android Bloom icon set.
 * and `frontend/webview/src/sidebar/Sidebar.tsx`.
 */
internal object BloomArtPaths {
    // 24x24 custom Bloom shapes
    const val MARK = "M12 6C8-5-5 8 6 12c-11 4 2 17 6 6 4 11 17-2 6-6 11-4-2-17-6-6Z"
    const val ALARM_STROKE = "M3 6 6 3m12 0 3 3M12 8v5l3 2"
    const val WARNING_FILL = "M9.4 4.5Q12 0 14.6 4.5l7.1 12.4Q24 21 19 21H5q-5 0-2.7-4.1Z"
    const val WARNING_STROKE = "M9.4 4.5Q12 0 14.6 4.5l7.1 12.4Q24 21 19 21H5q-5 0-2.7-4.1ZM12 9v4"
    const val ERROR_EVENODD = "M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 1 0 0-21ZM10.6 6.9a1.4 1.4 0 0 1 2.8 0v5a1.4 1.4 0 0 1-2.8 0ZM12 15a1.55 1.55 0 1 0 0 3.1 1.55 1.55 0 1 0 0-3.1Z"
    const val CHECKLIST_A = "m3 7 2 2 4-4m-6 11 2 2 4-4"
    const val CHECKLIST_B = "M13 7h8m-8 9h8"
    const val COMPACT = "M2 12h7m-4-4 4 4-4 4m17-4h-7m4-4-4 4 4 4"
    const val EXPAND_MORE = "M6 9l6 6 6-6"
    const val TUNE_LINES = "M3 7h18M3 17h18"
    const val CONVERSATION_BACK = "M14 8h2q6 0 6 6v6.5q0 1.8-1.6 1l-3.6-2H14a5.75 5.75 0 1 1 0-11.5Z"
    const val CONVERSATION_FRONT = "M8.5 2.5h3a6.5 6.5 0 0 1 0 13H8l-4.4 2.7Q2 19 2 17V9a6.5 6.5 0 0 1 6.5-6.5ZM7 8a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2Z"
    const val PROJECT_BACK = "M2 12V7q0-4 4-4h2q1.6 0 2.7 1.2L12.5 6H18q4 0 4 4v2Z"
    const val PROJECT_FRONT = "M2 9h20v7q0 5-5 5H7q-5 0-5-5Zm5 4a1 1 0 0 0 0 2h5a1 1 0 0 0 0-2Z"
    const val DEVICES_SCREEN = "M3 5h15v2h-1a5 5 0 0 0-5 5v3H3Z"
    const val DEVICES_MONITOR = "M5 3h11a4 4 0 0 1 4 4h-2.5A1.5 1.5 0 0 0 16 5.5H5A1.5 1.5 0 0 0 3.5 7v6A1.5 1.5 0 0 0 5 14.5h7V17h-2v1.5h1a1.25 1.25 0 0 1 0 2.5H6a1.25 1.25 0 0 1 0-2.5h1V17H5a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4Z"
    const val DEVICES_PHONE = "M16.5 8.5H20a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-3.5a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM17 18a.8.8 0 0 0 0 1.6h2.5a.8.8 0 0 0 0-1.6Z"
    const val PALETTE_BLADE = "M12 12C12 9.7 5.4 9.3 5.4 5.18A4.21 4.21 0 0 1 9.6.96C15.65.96 15.9 7.22 12 12Z"
    const val DARK_MOON = "M13 21.8A9.65 9.65 0 0 1 3.2 12c0-4.1 2.8-8.28 7.32-9.44 1.19-.3 1.87.6 1.4 1.65-2.9 6.07 1.79 12.86 8.37 11.5 1.17-.21 1.64.75.97 1.7A10 10 0 0 1 13 21.8Z"
    const val DARK_SPARK = "M18.7 1.65c.32-.72 1.2-.57 1.32.14l.46 1.97q.2.8 1.04 1.06l1.85.55c.83.25.83 1.03 0 1.3l-1.85.53q-.84.26-1.04 1.06l-.46 1.97c-.13.72-1 .86-1.32.14l-.66-2.14q-.24-.81-1.09-1.03l-1.91-.53c-.78-.2-.78-1.06 0-1.3l1.91-.55q.85-.23 1.09-1.04Z"
    const val STOP_ALL_STACK = "M3 9v7a5 5 0 0 0 5 5h7"
    const val ATTACH_HILLS = "m3.8 17 4.1-4.2a2 2 0 0 1 2.9 0l2.3 2.4m-1.7-1.8 3.8-4a2 2 0 0 1 2.9 0l2.8 3"
    const val SEND = "M3 4.36C2.53 2.96 3.68 2 4.99 2.61l16.2 7.9c1.27.62 1.27 2.36 0 2.98l-16.2 7.9C3.68 22 2.53 21.04 3 19.64l1.95-5.96 8.77-1.05c.75-.1.75-1.16 0-1.26L4.95 10.32Z"
    const val QUEUE_PLANE = "M5 5.5c-.43-1.3.76-2.25 1.87-1.7l14.1 6.84c1.18.58 1.18 2.14 0 2.72L6.87 20.2C5.76 20.75 4.57 19.8 5 18.5l1.68-5 7.38-.9a.6.6 0 0 0 0-1.2l-7.38-.9Z"
    const val QUEUE_TRAIL = "M1.6 6.25 3.5 12l-1.9 5.75"
    const val DRAWER_REPLY = "M10 4 2 11l8 7v-4q7-1 12 6 0-12-12-12Z"
    const val DRAWER_ARROW = "M9 6l6 6-6 6"
    const val DRAWER_CLOUD = "M4.2 13a3.9 3.9 0 0 1-.7-7.7A4.8 4.8 0 0 1 12.8 7a3 3 0 0 1-.4 6Z"

    // 960x960 Material Symbols Rounded verbatim from Art.tsx
    val symbols: Map<String, String> = mapOf(
        "menu" to "M157 228Q138 228 125.0 241.5Q112 255 112.0 274.0Q112 293 125.0 306.0Q138 319 157 319H803Q822 319 835.0 306.0Q848 293 848.0 274.0Q848 255 835.0 241.5Q822 228 803 228ZM157 434Q138 434 125.0 447.5Q112 461 112.0 480.0Q112 499 125.0 512.5Q138 526 157 526H803Q822 526 835.0 512.5Q848 499 848.0 480.0Q848 461 835.0 447.5Q822 434 803 434ZM157 641Q138 641 125.0 654.0Q112 667 112.0 686.0Q112 705 125.0 718.5Q138 732 157 732H803Q822 732 835.0 718.5Q848 705 848.0 686.0Q848 667 835.0 654.0Q822 641 803 641Z",
        "group" to "M33 268Q33 305 51.5 335.0Q70 365 101 381Q164 413 229.0 428.5Q294 444 361 444Q428 444 493.0 428.5Q558 413 620 382Q651 366 670.0 335.5Q689 305 689 268V239Q689 201 662.5 174.5Q636 148 598 148H124Q86 148 59.5 174.5Q33 201 33 239ZM836 148H742Q755 168 762.0 191.0Q769 214 769 239V274Q769 320 744.5 364.0Q720 408 672 439Q721 433 766.5 417.5Q812 402 851 382Q888 362 907.5 334.5Q927 307 927 275V239Q927 201 900.5 174.5Q874 148 836 148ZM361.0 484.0Q293 484 245.0 532.0Q197 580 197.0 648.0Q197 716 245.0 764.0Q293 812 361.0 812.0Q429 812 477.0 764.0Q525 716 525.0 648.0Q525 580 477.0 532.0Q429 484 361.0 484.0ZM608 484Q597 484 580.5 486.5Q564 489 552 493Q579 525 593.5 565.0Q608 605 608 648Q608 691 593.5 731.0Q579 771 552 803Q566 809 580.0 810.5Q594 812 608 812Q676 812 724.0 764.0Q772 716 772.0 648.0Q772 580 724.0 532.0Q676 484 608 484ZM124 239H598V267Q598 278 592.5 287.0Q587 296 578 300Q525 327 471.0 340.0Q417 353 361 353Q305 353 250.5 340.0Q196 327 144 300Q135 296 129.5 287.0Q124 278 124 267ZM360.5 571.0Q392 571 414.5 593.5Q437 616 437.0 648.0Q437 680 414.5 702.5Q392 725 360.5 725.0Q329 725 306.5 702.5Q284 680 284.0 648.5Q284 617 306.5 594.0Q329 571 360.5 571.0ZM598 239H124V267Q124 278 129.5 286.5Q135 295 144 300Q196 327 250.5 340.0Q305 353 361 353Q417 353 471.0 340.0Q525 327 578 300Q587 295 592.5 286.5Q598 278 598 267ZM360.5 571.0Q329 571 306.5 594.0Q284 617 284.0 648.5Q284 680 306.5 702.5Q329 725 360.5 725.0Q392 725 414.5 702.5Q437 680 437.0 648.5Q437 617 414.5 594.0Q392 571 360.5 571.0Z",
        "add" to "M434 434H237Q218 434 205.0 447.5Q192 461 192.0 480.0Q192 499 205.0 512.5Q218 526 237 526H434V723Q434 742 447.5 755.0Q461 768 480.0 768.0Q499 768 512.5 755.0Q526 742 526 723V526H723Q742 526 755.0 512.5Q768 499 768.0 480.0Q768 461 755.0 447.5Q742 434 723 434H526V237Q526 218 512.5 205.0Q499 192 480.0 192.0Q461 192 447.5 205.0Q434 218 434 237Z",
        "close" to "M480 416 288 224Q275 211 256.0 211.0Q237 211 224 224Q211 237 211.0 256.0Q211 275 224 288L416 480L224 672Q211 685 211.0 704.0Q211 723 224 736Q237 749 256.0 749.0Q275 749 288 736L480 544L672 736Q685 749 704.0 749.0Q723 749 736 736Q749 723 749.0 704.0Q749 685 736 672L544 480L736 288Q749 275 749.0 256.0Q749 237 736 224Q723 211 704.0 211.0Q685 211 672 224Z",
        "stop" to "M232 323V637Q232 675 258.5 701.5Q285 728 323 728H637Q675 728 701.5 701.5Q728 675 728 637V323Q728 285 701.5 258.5Q675 232 637 232H323Q285 232 258.5 258.5Q232 285 232 323ZM323 323H637Q637 323 637.0 323.0Q637 323 637 323V637Q637 637 637.0 637.0Q637 637 637 637H323Q323 637 323.0 637.0Q323 637 323 637V323Q323 323 323.0 323.0Q323 323 323 323ZM323 323Q323 323 323.0 323.0Q323 323 323 323V637Q323 637 323.0 637.0Q323 637 323 637H637Q637 637 637.0 637.0Q637 637 637 637V323Q637 323 637.0 323.0Q637 323 637 323Z",
        "check" to "M382 362 717 697Q730 711 748.5 711.0Q767 711 781.0 697.0Q795 683 795.0 664.5Q795 646 781 632L414 264Q400 251 382.0 251.0Q364 251 350 264L178 436Q165 450 165.0 468.5Q165 487 179.0 501.0Q193 515 211.5 515.0Q230 515 244 501Z",
        "folder_open" to "M163 152Q125 152 98.5 178.5Q72 205 72 243V717Q72 755 98.5 781.5Q125 808 163 808H359Q377 808 393.5 801.0Q410 794 423 782L480 725H843Q862 725 875.0 711.5Q888 698 888.0 679.0Q888 660 875.0 647.0Q862 634 843 634H442L359 717H163Q163 717 163.0 717.0Q163 717 163 717V242Q163 242 163.0 242.0Q163 242 163 242L238 489Q247 518 271.5 536.0Q296 554 326 554H823Q869 554 896.0 516.5Q923 479 910 436L846 223Q835 189 809.5 170.5Q784 152 749 152ZM259 243H756Q756 243 756.0 243.0Q756 243 756 243L823 463Q823 463 823.0 463.0Q823 463 823 463H326Q326 463 326.0 463.0Q326 463 326 463ZM163 489V717Q163 717 163.0 717.0Q163 717 163 717H359L442 634H325Q260 634 211.5 593.0Q163 552 163 489ZM259 243 326 463Q326 463 326.0 463.0Q326 463 326 463H823Q823 463 823.0 463.0Q823 463 823 463L756 243Q756 243 756.0 243.0Q756 243 756 243Z",
        "view_kanban" to "M203 112Q165 112 138.5 138.5Q112 165 112 203V757Q112 795 138.5 821.5Q165 848 203 848H757Q795 848 821.5 821.5Q848 795 848 757V203Q848 165 821.5 138.5Q795 112 757 112ZM203 203H757Q757 203 757.0 203.0Q757 203 757 203V757Q757 757 757.0 757.0Q757 757 757 757H203Q203 757 203.0 757.0Q203 757 203 757V203Q203 203 203.0 203.0Q203 203 203 203ZM203 757H757Q757 757 757.0 757.0Q757 757 757 757V203Q757 203 757.0 203.0Q757 203 757 203H203Q203 203 203.0 203.0Q203 203 203 203V757Q203 757 203.0 757.0Q203 757 203 757ZM281 639V321Q281 304 292.5 292.5Q304 281 321.0 281.0Q338 281 349.5 292.5Q361 304 361 321V639Q361 656 349.5 667.5Q338 679 321.0 679.0Q304 679 292.5 667.5Q281 656 281 639ZM599 639V401Q599 384 610.5 372.5Q622 361 639.0 361.0Q656 361 667.5 372.5Q679 384 679 401V639Q679 656 667.5 667.5Q656 679 639.0 679.0Q622 679 610.5 667.5Q599 656 599 639ZM440 639V521Q440 504 451.5 492.5Q463 481 480.0 481.0Q497 481 508.5 492.5Q520 504 520 521V639Q520 656 508.5 667.5Q497 679 480.0 679.0Q463 679 451.5 667.5Q440 656 440 639Z",
        "settings" to "M428 72Q400 72 380.0 90.5Q360 109 356 136L347 202Q335 207 325.5 213.0Q316 219 306 226L244 200Q218 188 192.0 197.5Q166 207 151 231L100 321Q85 345 91.5 372.0Q98 399 120 417L172 457Q172 463 172.0 468.5Q172 474 172 480Q172 486 172.0 491.5Q172 497 172 503L120 543Q97 560 91.0 587.5Q85 615 100 639L151 729Q166 753 192.0 762.0Q218 771 244 760L307 734Q316 741 326.0 747.0Q336 753 347 757L356 824Q360 851 380.0 869.5Q400 888 428 888H532Q560 888 580.0 869.5Q600 851 604 824L613 757Q625 753 634.5 747.0Q644 741 654 734L716 760Q742 771 768.0 762.0Q794 753 809 729L860 639Q875 615 869.0 587.5Q863 560 840 543L787 503Q788 497 788.0 491.5Q788 486 788 480Q788 474 788.0 468.5Q788 463 786 457L839 417Q862 400 868.0 372.5Q874 345 859 321L807 231Q792 207 766.0 197.5Q740 188 714 200L653 226Q644 219 634.0 213.0Q624 207 613 202L604 136Q600 109 580.0 90.5Q560 72 532 72ZM443 163H516L530 268Q562 276 589.0 292.0Q616 308 638 331L737 290L773 353L687 418Q692 432 694.5 448.0Q697 464 697 480Q697 496 694.5 512.0Q692 528 687 542L773 607L737 670L638 628Q616 652 589.0 668.0Q562 684 530 692L517 797H443L430 692Q398 684 371.0 668.0Q344 652 321 629L223 670L187 607L272 543Q267 528 264.5 512.5Q262 497 262 480Q262 464 264.5 448.5Q267 433 272 417L187 353L223 290L321 331Q344 308 371.0 292.0Q398 276 430 268ZM481 340Q539 340 580.0 381.0Q621 422 621.0 480.0Q621 538 580.0 579.0Q539 620 481 620Q423 620 382.0 579.0Q341 538 341.0 480.0Q341 422 382.0 381.0Q423 340 481 340ZM443 163 430 268Q398 276 371.0 292.0Q344 308 321 331L223 290L187 353L272 417Q267 433 264.5 448.5Q262 464 262 480Q262 497 264.5 512.5Q267 528 272 543L187 607L223 670L321 629Q344 652 371.0 668.0Q398 684 430 692L443 797H517L530 692Q562 684 589.0 668.0Q616 652 638 628L737 670L773 607L687 542Q692 528 694.5 512.0Q697 496 697 480Q697 464 694.5 448.0Q692 432 687 418L773 353L737 290L638 331Q616 308 589.0 292.0Q562 276 530 268L516 163Z",
        "search" to "M378 314Q267 314 190.0 391.5Q113 469 113.0 580.0Q113 691 190.0 768.5Q267 846 378 846Q489 846 566.5 768.5Q644 691 644 580Q644 536 630.5 497.0Q617 458 594 429L816 206Q828 193 828.0 174.0Q828 155 815 143Q803 130 783.5 130.0Q764 130 752 143L530 365Q500 342 461.0 328.0Q422 314 378 314ZM378 406Q451 406 502.0 456.5Q553 507 553.0 580.0Q553 653 502.0 703.5Q451 754 378 754Q305 754 254.5 703.5Q204 653 204.0 580.0Q204 507 254.5 456.5Q305 406 378 406Z",
        "history" to "M480 112Q352 112 253.0 189.0Q154 266 124 386Q119 403 130.5 417.0Q142 431 161 433Q179 436 194.0 427.0Q209 418 215 400Q240 313 313.5 258.0Q387 203 480 203Q595 203 676.0 283.5Q757 364 757 480Q757 596 676.0 676.5Q595 757 480 757Q413 757 355.0 727.0Q297 697 257 644H318Q336 644 348.0 632.0Q360 620 360.0 602.0Q360 584 348.0 572.0Q336 560 318 560H159Q140 560 127.0 573.0Q114 586 114 606V764Q114 782 126.0 794.0Q138 806 155.5 806.0Q173 806 185.0 794.0Q197 782 197 764V716Q250 779 323.5 813.5Q397 848 480 848Q556 848 623.0 819.0Q690 790 739.5 740.5Q789 691 818.5 623.5Q848 556 848 480Q848 404 818.5 336.5Q789 269 739.5 219.5Q690 170 623.0 141.0Q556 112 480 112ZM522 496 620 398Q631 387 631.0 369.0Q631 351 620 340Q608 328 590.5 328.0Q573 328 561 340L452 449Q445 455 441.5 463.5Q438 472 438 481V638Q438 656 450.5 668.0Q463 680 480.5 680.0Q498 680 510.0 668.0Q522 656 522 638Z",
        "refresh" to "M479 152Q342 152 246.5 247.5Q151 343 151.0 480.0Q151 617 246.5 712.5Q342 808 479 808Q550 808 614.5 779.0Q679 750 725 695V766Q725 784 737.0 796.0Q749 808 767.0 808.0Q785 808 797.0 796.0Q809 784 809 766V562Q809 543 796.0 529.5Q783 516 764 516H559Q541 516 529.0 528.5Q517 541 517.0 558.5Q517 576 529.0 588.0Q541 600 559 600H684Q652 655 597.5 686.0Q543 717 479 717Q380 717 311.0 648.0Q242 579 242 480Q242 381 311.0 312.0Q380 243 479 243Q544 243 599.0 275.5Q654 308 685 363Q694 379 711.0 385.0Q728 391 745 385Q763 379 771.0 361.5Q779 344 770 329Q728 248 650.5 200.0Q573 152 479 152Z",
        "edit" to "M203 203H260L635 578L578 635L203 259ZM157 112Q138 112 125.0 125.0Q112 138 112 157V260Q112 278 119.0 294.5Q126 311 138 324L639 824Q652 836 667.0 842.0Q682 848 699 848Q715 848 731.0 842.0Q747 836 759 823L824 758Q837 746 842.5 730.0Q848 714 848 698Q848 682 842.5 666.5Q837 651 824 638L324 138Q311 126 294.5 119.0Q278 112 260 112ZM699 642 755 698 698 755 642 699ZM203 203V259L578 635L635 578L260 203Z",
        "reply" to "M285 474 392 368Q406 354 405.5 336.0Q405 318 391 304Q378 291 359.5 291.0Q341 291 328 304L144 488Q130 502 130.0 520.0Q130 538 144 552L328 736Q340 749 359.0 749.0Q378 749 391 736Q405 722 405.0 703.5Q405 685 391 671L285 566H643Q728 566 788.0 505.5Q848 445 848 360V237Q848 218 835.0 205.0Q822 192 802.5 192.0Q783 192 770.0 205.0Q757 218 757 237V360Q757 408 723.5 441.0Q690 474 643 474Z",
        "archive" to "M437 515V402L407 432Q395 444 377.0 443.5Q359 443 347 431Q335 419 335.0 401.0Q335 383 347 371L448 270Q462 256 480.0 256.0Q498 256 512 270L613 371Q625 383 625.0 401.0Q625 419 612 432Q601 444 583.0 444.0Q565 444 553 432L523 402V515Q523 533 510.5 545.5Q498 558 480.0 558.0Q462 558 449.5 545.5Q437 533 437 515ZM203 629V203Q203 203 203.0 203.0Q203 203 203 203H757Q757 203 757.0 203.0Q757 203 757 203V629ZM203 112Q165 112 138.5 138.5Q112 165 112 203V690Q112 707 117.5 721.5Q123 736 133 749L190 817Q202 832 220.0 840.0Q238 848 258 848H702Q722 848 740.0 840.0Q758 832 770 817L827 749Q837 736 842.5 721.5Q848 707 848 690V203Q848 165 821.5 138.5Q795 112 757 112ZM224 717H736L702 757Q702 757 702.0 757.0Q702 757 702 757H258Q258 757 258.0 757.0Q258 757 258 757ZM203 629H757V203Q757 203 757.0 203.0Q757 203 757 203H203Q203 203 203.0 203.0Q203 203 203 203Z",
        "delete" to "M277 112Q240 112 213.0 138.5Q186 165 186 203V717Q167 717 154.0 730.5Q141 744 141.0 763.0Q141 782 154.0 795.0Q167 808 186 808H354Q354 828 367.5 841.0Q381 854 400 854H560Q579 854 592.0 841.0Q605 828 605 808H774Q793 808 806.0 795.0Q819 782 819.0 763.0Q819 744 806.0 730.5Q793 717 774 717V203Q774 165 747.0 138.5Q720 112 683 112ZM683 717H277V203Q277 203 277.0 203.0Q277 203 277 203H683Q683 203 683.0 203.0Q683 203 683 203ZM441 323V598Q441 616 429.0 628.0Q417 640 399.0 640.0Q381 640 368.5 628.0Q356 616 356 598V323Q356 305 368.5 292.5Q381 280 399.0 280.0Q417 280 429.0 292.5Q441 305 441 323ZM604 323V598Q604 616 592.0 628.0Q580 640 562.0 640.0Q544 640 531.5 628.0Q519 616 519 598V323Q519 305 531.5 292.5Q544 280 562.0 280.0Q580 280 592.0 292.5Q604 305 604 323ZM277 717H683V203Q683 203 683.0 203.0Q683 203 683 203H277Q277 203 277.0 203.0Q277 203 277 203Z",
        "unarchive" to "M523 296V409L553 379Q565 368 583.0 368.0Q601 368 613 380Q625 392 625.0 410.0Q625 428 613 440L512 540Q498 554 480.0 554.0Q462 554 448 540L347 440Q335 428 335.0 410.0Q335 392 348 379Q359 368 377.0 368.0Q395 368 407 379L437 409V296Q437 278 449.5 265.5Q462 253 480.0 253.0Q498 253 510.5 265.5Q523 278 523 296ZM203 629V203Q203 203 203.0 203.0Q203 203 203 203H757Q757 203 757.0 203.0Q757 203 757 203V629ZM203 112Q165 112 138.5 138.5Q112 165 112 203V690Q112 707 117.5 721.5Q123 736 133 749L190 817Q202 832 220.0 840.0Q238 848 258 848H702Q722 848 740.0 840.0Q758 832 770 817L827 749Q837 736 842.5 721.5Q848 707 848 690V203Q848 165 821.5 138.5Q795 112 757 112ZM224 717H736L702 757Q702 757 702.0 757.0Q702 757 702 757H258Q258 757 258.0 757.0Q258 757 258 757ZM203 629H757V203Q757 203 757.0 203.0Q757 203 757 203H203Q203 203 203.0 203.0Q203 203 203 203Z",
        "changes" to "M490-610v54q0 12.75 8.68 21.37 8.67 8.63 21.5 8.63 12.82 0 21.32-8.63 8.5-8.62 8.5-21.37v-54h54q12.75 0 21.38-8.68 8.62-8.67 8.62-21.5 0-12.82-8.62-21.32-8.63-8.5-21.38-8.5h-54v-54q0-12.75-8.68-21.38-8.67-8.62-21.5-8.62-12.82 0-21.32 8.62-8.5 8.63-8.5 21.38v54h-54q-12.75 0-21.37 8.68-8.63 8.67-8.63 21.5 0 12.82 8.63 21.32 8.62 8.5 21.37 8.5h54Zm-54 240h168q12.75 0 21.38-8.68 8.62-8.67 8.62-21.5 0-12.82-8.62-21.32-8.63-8.5-21.38-8.5H436q-12.75 0-21.37 8.68-8.63 8.67-8.63 21.5 0 12.82 8.63 21.32 8.62 8.5 21.37 8.5ZM260-160q-24 0-42-18t-18-42v-640q0-24 18-42t42-18h323q12.44 0 23.72 5T626-902l196 196q8 8 13 19.28 5 11.28 5 23.72v443q0 24-18 42t-42 18H260ZM140-40q-24 0-42-18t-18-42v-589q0-12.75 8.68-21.38 8.67-8.62 21.5-8.62 12.82 0 21.32 8.62 8.5 8.63 8.5 21.38v589h468q12.75 0 21.38 8.68 8.62 8.67 8.62 21.5 0 12.82-8.62 21.32Q620.75-40 608-40H140Z",
        "view_quilt" to "M196 440Q120 440 120 516V764Q120 840 196 840H364Q440 840 440 764V516Q440 440 364 440ZM216 524H344Q356 524 356 536V744Q356 756 344 756H216Q204 756 204 744V536Q204 524 216 524ZM196 120Q120 120 120 196V284Q120 360 196 360H364Q440 360 440 284V196Q440 120 364 120ZM216 204H344Q356 204 356 216V264Q356 276 344 276H216Q204 276 204 264V216Q204 204 216 204ZM596 600Q520 600 520 676V764Q520 840 596 840H764Q840 840 840 764V676Q840 600 764 600ZM616 684H744Q756 684 756 696V744Q756 756 744 756H616Q604 756 604 744V696Q604 684 616 684ZM596 120Q520 120 520 196V444Q520 520 596 520H764Q840 520 840 444V196Q840 120 764 120ZM616 204H744Q756 204 756 216V424Q756 436 744 436H616Q604 436 604 424V216Q604 204 616 204Z",
        "back" to "M313 434L506 241Q520 227 520 208.5Q520 190 506 176Q492 162 473.5 162Q455 162 441 176L176 441Q163 454 163 480Q163 506 176 519L441 784Q455 798 473.5 798Q492 798 506 784Q520 770 520 751.5Q520 733 506 719L313 526H764Q783 526 796.5 512.5Q810 499 810 480Q810 461 796.5 447.5Q783 434 764 434Z",
        "chat_bubble" to "M203 848Q165 848 138.5 821.5Q112 795 112 757V176Q112 149 135 136Q158 123 181 142L304 264H757Q795 264 821.5 290.5Q848 317 848 355V757Q848 795 821.5 821.5Q795 848 757 848ZM203 757H757V355H267L203 291ZM312 586Q293 586 280 599Q267 612 267 631Q267 650 280 663Q293 676 312 676H648Q667 676 680 663Q693 650 693 631Q693 612 680 599Q667 586 648 586ZM312 446Q293 446 280 459Q267 472 267 491Q267 510 280 523Q293 536 312 536H524Q543 536 556 523Q569 510 569 491Q569 472 556 459Q543 446 524 446Z",
        "download" to "M480 318Q462 318 448 332L294 486Q280 500 280.5 518.5Q281 537 295 550Q308 563 326.5 563Q345 563 358 550L434 474V784Q434 803 447.5 816.5Q461 830 480 830Q499 830 512.5 816.5Q526 803 526 784V474L602 550Q615 563 633.5 563Q652 563 665 550Q679 537 679.5 518.5Q680 500 666 486L512 332Q498 318 480 318ZM232 138Q194 138 167.5 164.5Q141 191 141 229V306Q141 325 154.5 338.5Q168 352 187 352Q206 352 219 338.5Q232 325 232 306V229H728V306Q728 325 741 338.5Q754 352 773 352Q792 352 805.5 338.5Q819 325 819 306V229Q819 191 792.5 164.5Q766 138 728 138Z",
        "swap_horiz" to "M272 204Q254 204 241 217L125 333Q112 346 112 365Q112 384 125 397L241 513Q254 526 272.5 526Q291 526 304 513Q317 500 317 481.5Q317 463 304 450L264 410H542Q561 410 574 397Q587 384 587 365Q587 346 574 333Q561 320 542 320H264L304 280Q317 267 317 248.5Q317 230 304 217Q291 204 272 204ZM688 756Q706 756 719 743L835 627Q848 614 848 595Q848 576 835 563L719 447Q706 434 687.5 434Q669 434 656 447Q643 460 643 478.5Q643 497 656 510L696 550H418Q399 550 386 563Q373 576 373 595Q373 614 386 627Q399 640 418 640H696L656 680Q643 693 643 711.5Q643 730 656 743Q669 756 688 756Z",
        "open_in_full" to "M196 152Q177 152 164 165Q151 178 151 197V404Q151 423 164.5 436Q178 449 197 449Q216 449 229 436Q242 423 242 404V306L412 476Q425 489 444 489Q463 489 476 476Q489 463 489 444Q489 425 476 412L306 242H404Q423 242 436 229Q449 216 449 197Q449 178 436 165Q423 152 404 152ZM764 808Q783 808 796 795Q809 782 809 763V556Q809 537 795.5 524Q782 511 763 511Q744 511 731 524Q718 537 718 556V654L548 484Q535 471 516 471Q497 471 484 484Q471 497 471 516Q471 535 484 548L654 718H556Q537 718 524 731Q511 744 511 763Q511 782 524 795Q537 808 556 808Z",
        "close_fullscreen" to "M404 449Q423 449 436 436Q449 423 449 404V197Q449 178 436 165Q423 152 404 152Q385 152 372 165Q359 178 359 197V295L190 126Q177 113 158 113Q139 113 126 126Q113 139 113 158Q113 177 126 190L295 359H197Q178 359 165 372Q152 385 152 404Q152 423 165 436Q178 449 197 449ZM556 511Q537 511 524 524Q511 537 511 556V763Q511 782 524 795Q537 808 556 808Q575 808 588 795Q601 782 601 763V665L770 834Q783 847 802 847Q821 847 834 834Q847 821 847 802Q847 783 834 770L665 601H763Q782 601 795 588Q808 575 808 556Q808 537 795 524Q782 511 763 511Z",
        "push_pin" to "M640 502L718 424Q731 411 731 392Q731 373 718 360Q705 347 686 347H525V166Q525 147 511.5 133.5Q498 120 480 120Q462 120 448.5 133.5Q435 147 435 166V347H274Q255 347 242 360Q229 373 229 392Q229 411 242 424L320 502V740H292Q273 740 260 753Q247 766 247 785Q247 804 260 817Q273 830 292 830H668Q687 830 700 817Q713 804 713 785Q713 766 700 753Q687 740 668 740H640ZM366 437H594L550 481V740H410V481Z",
    )

    private val parsedCache = HashMap<String, Path>()

    fun parseNodes(d: String) = PathParser().parsePathString(d).toNodes()

    fun path(d: String, evenOdd: Boolean = false): Path {
        val key = if (evenOdd) "eo:$d" else d
        synchronized(parsedCache) {
            return parsedCache.getOrPut(key) {
                PathParser().parsePathString(d).toPath().apply {
                    if (evenOdd) fillType = PathFillType.EvenOdd
                }
            }
        }
    }

    val allShapeNames: List<String> = listOf(
        "alarm", "warning", "error", "info", "checklist", "compact", "expand_more", "tune",
        "mark", "conversation", "project", "devices", "palette", "light_mode", "dark_mode",
        "stop_all", "attach", "send", "queue", "drawer_reply", "drawer_arrow", "drawer_cloud",
    ) + symbols.keys.toList()
}

/**
 * Draws a registered Android Bloom icon on a Compose canvas.
 */
@Composable
internal fun BloomArtIcon(
    name: String,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalBloomColors.current.ink,
) {
    val bloom = LocalBloomColors.current
    val sym = remember(name) { BloomArtPaths.symbols[name] }

    Canvas(modifier = modifier.size(size)) {
        val s24 = this.size.minDimension / 24f
        if (sym != null) {
            val s960 = this.size.minDimension / 960f
            val p = BloomArtPaths.path(sym)
            withTransform({
                if (name == "changes") {
                    scale(scaleX = s960, scaleY = s960, pivot = Offset.Zero)
                    translate(left = 0f, top = 960f)
                } else {
                    scale(scaleX = s960, scaleY = -s960, pivot = Offset.Zero)
                    translate(left = 0f, top = -960f)
                }
            }) {
                drawPath(p, color = tint)
            }
            return@Canvas
        }

        when (name) {
            "mark" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.MARK), color = tint)
            }
            "conversation" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.CONVERSATION_BACK), color = tint.copy(alpha = 0.36f))
                drawPath(BloomArtPaths.path(BloomArtPaths.CONVERSATION_FRONT, evenOdd = true), color = tint)
            }
            "project" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.PROJECT_BACK), color = tint.copy(alpha = 0.40f))
                drawPath(BloomArtPaths.path(BloomArtPaths.PROJECT_FRONT, evenOdd = true), color = tint)
            }
            "devices" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.DEVICES_SCREEN), color = tint.copy(alpha = 0.28f))
                drawPath(BloomArtPaths.path(BloomArtPaths.DEVICES_MONITOR), color = tint)
                drawPath(BloomArtPaths.path(BloomArtPaths.DEVICES_PHONE, evenOdd = true), color = tint)
            }
            "palette" -> draw24(s24) {
                val blade = BloomArtPaths.path(BloomArtPaths.PALETTE_BLADE)
                val colors = listOf(
                    0f to Color(0xFF7872FF),
                    90f to Color(0xFFFF906F),
                    180f to Color(0xFFFFC750),
                    270f to Color(0xFF21B895),
                )
                colors.forEach { (deg, c) ->
                    rotate(degrees = deg, pivot = Offset(12f, 12f)) {
                        drawPath(blade, color = c)
                    }
                }
                drawCircle(color = bloom.pane, radius = 3.05f, center = Offset(12f, 12f))
            }
            "light_mode" -> draw24(s24) {
                val sun = Color(0xFFFFB626)
                drawCircle(color = sun, radius = 5.7f, center = Offset(12f, 12f))
                for (i in 0 until 8) {
                    rotate(degrees = i * 45f, pivot = Offset(12f, 12f)) {
                        drawLine(sun, Offset(12f, 1.15f), Offset(12f, 3.6f), strokeWidth = 2.3f, cap = StrokeCap.Round)
                    }
                }
            }
            "dark_mode" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.DARK_MOON), color = tint)
                drawPath(BloomArtPaths.path(BloomArtPaths.DARK_SPARK), color = bloom.spark)
            }
            "stop_all" -> draw24(s24) {
                drawRoundRect(
                    color = tint,
                    topLeft = Offset(7f, 3f),
                    size = Size(14f, 14f),
                    cornerRadius = CornerRadius(4f, 4f),
                )
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.STOP_ALL_STACK),
                    color = tint,
                    style = Stroke(width = 2.8f, cap = StrokeCap.Round),
                )
            }
            "attach" -> draw24(s24) {
                drawRoundRect(
                    color = tint,
                    topLeft = Offset(3f, 3f),
                    size = Size(18f, 18f),
                    cornerRadius = CornerRadius(5f, 5f),
                    style = Stroke(width = 1.9f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
                drawCircle(color = tint, radius = 1.65f, center = Offset(8.25f, 8.5f))
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.ATTACH_HILLS),
                    color = tint,
                    style = Stroke(width = 1.9f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            "send" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.SEND), color = tint)
            }
            "queue" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.QUEUE_PLANE), color = tint)
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.QUEUE_TRAIL),
                    color = tint,
                    style = Stroke(width = 1.9f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            "alarm" -> draw24(s24) {
                drawCircle(color = tint.copy(alpha = 0.18f), radius = 9f, center = Offset(12f, 13f))
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.ALARM_STROKE),
                    color = tint,
                    style = Stroke(width = 2.6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
                drawCircle(color = tint, radius = 8.25f, center = Offset(12f, 13f), style = Stroke(width = 2.4f))
            }
            "warning" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.WARNING_FILL), color = tint.copy(alpha = 0.19f))
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.WARNING_STROKE),
                    color = tint,
                    style = Stroke(width = 2.2f, cap = StrokeCap.Round),
                )
                drawCircle(color = tint, radius = 1.35f, center = Offset(12f, 17f))
            }
            "error" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.ERROR_EVENODD, evenOdd = true), color = tint)
            }
            "info" -> draw24(s24) {
                drawCircle(color = tint.copy(alpha = 0.18f), radius = 10.5f, center = Offset(12f, 12f))
                drawCircle(color = tint, radius = 1.55f, center = Offset(12f, 7.5f))
                drawRoundRect(tint, Offset(10.6f, 10.5f), Size(2.8f, 7.5f), CornerRadius(1.4f, 1.4f))
            }
            "checklist" -> draw24(s24) {
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.CHECKLIST_A),
                    color = tint,
                    style = Stroke(width = 2.5f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.CHECKLIST_B),
                    color = tint.copy(alpha = 0.7f),
                    style = Stroke(width = 2.5f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            "compact" -> draw24(s24) {
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.COMPACT),
                    color = tint,
                    style = Stroke(width = 2.8f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            "expand_more" -> draw24(s24) {
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.EXPAND_MORE),
                    color = tint,
                    style = Stroke(width = 2.8f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            "tune" -> draw24(s24) {
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.TUNE_LINES),
                    color = tint,
                    style = Stroke(width = 2.3f, cap = StrokeCap.Round),
                )
                drawCircle(color = bloom.bg, radius = 3f, center = Offset(8f, 7f))
                drawCircle(color = tint, radius = 3f, center = Offset(8f, 7f), style = Stroke(width = 2.3f))
                drawCircle(color = bloom.bg, radius = 3f, center = Offset(16f, 17f))
                drawCircle(color = tint, radius = 3f, center = Offset(16f, 17f), style = Stroke(width = 2.3f))
            }
            "drawer_reply" -> draw24(s24) {
                drawPath(BloomArtPaths.path(BloomArtPaths.DRAWER_REPLY), color = tint)
            }
            "drawer_arrow" -> draw24(s24) {
                drawPath(
                    BloomArtPaths.path(BloomArtPaths.DRAWER_ARROW),
                    color = tint,
                    style = Stroke(width = 2.8f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            "drawer_cloud" -> {
                val s16 = this.size.minDimension / 16f
                withTransform({ scale(s16, s16, Offset.Zero) }) {
                    drawPath(BloomArtPaths.path(BloomArtPaths.DRAWER_CLOUD), color = tint)
                }
            }
        }
    }
}

private inline fun DrawScope.draw24(scaleFactor: Float, block: DrawScope.() -> Unit) {
    withTransform({ scale(scaleFactor, scaleFactor, Offset.Zero) }) {
        block()
    }
}

// Named convenience wrappers preserving existing call sites cleanly
@Composable
internal fun BloomMarkIcon(modifier: Modifier = Modifier, size: Dp = 32.dp, tint: Color = LocalBloomColors.current.accent) =
    BloomArtIcon("mark", modifier, size, tint)

@Composable
internal fun BloomPalettePinwheelIcon(modifier: Modifier = Modifier, size: Dp = 20.dp) =
    BloomArtIcon("palette", modifier, size)

@Composable
internal fun BloomSunIcon(modifier: Modifier = Modifier, size: Dp = 20.dp) =
    BloomArtIcon("light_mode", modifier, size)

@Composable
internal fun BloomMoonIcon(modifier: Modifier = Modifier, size: Dp = 20.dp, tint: Color = LocalBloomColors.current.accent) =
    BloomArtIcon("dark_mode", modifier, size, tint)

@Composable
internal fun BloomSendIcon(modifier: Modifier = Modifier, size: Dp = 20.dp, tint: Color = LocalBloomColors.current.on) =
    BloomArtIcon("send", modifier, size, tint)

@Composable
internal fun BloomQueueIcon(modifier: Modifier = Modifier, size: Dp = 18.dp, tint: Color = LocalBloomColors.current.ink) =
    BloomArtIcon("queue", modifier, size, tint)

@Composable
internal fun BloomStopAllIcon(modifier: Modifier = Modifier, size: Dp = 18.dp, tint: Color = LocalBloomColors.current.error) =
    BloomArtIcon("stop_all", modifier, size, tint)

@Composable
internal fun BloomAttachIcon(modifier: Modifier = Modifier, size: Dp = 20.dp, tint: Color = LocalBloomColors.current.dim) =
    BloomArtIcon("attach", modifier, size, tint)
