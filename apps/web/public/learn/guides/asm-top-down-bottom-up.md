There are two ways to build an assembly, and most real products use both. The choice decides where each dimension lives, so make it on purpose.

**Bottom-up.** Each part is designed on its own, in its own Component, and then placed with mates. Nothing in one part knows about another.

- Good for bought parts (bearings, motors, screws), parts reused across products, and parts a supplier or another team owns.
- Changes stay local: editing a bracket cannot break a housing.
- The risk is the interfaces. Two parts that must match (a bore and a bearing, a hole pattern and its screws) only match because someone typed the same number twice. The assembly's [interference check](cmd:assembly.interference) is where that goes wrong.

**Top-down.** The parts are designed from the assembly: a layout or a first part sets the key sizes, and the other parts take their interfaces from it.

- Good for parts that only make sense together: a cover and its base, a housing and its bearing, the two halves of an enclosure, jaws that must meet.
- One change at the top flows down to every part that depends on it.
- The risk is hidden dependency. Change the layout and parts you were not thinking about move. Classic CAD tools also suffer rebuild cascades and circular references here.

**Four ways to do top-down in Thrivima.**

| Way | What it is | Use it when |
|---|---|---|
| Several parts in one Component | Model them side by side; later features see earlier parts. A [Component mate](lesson:asm-studio-mates) places one on another. | The parts are designed together by one person and change together |
| Shared variables | Document variables used by several Components | A few numbers (a wall, a pitch, a width) drive many parts |
| Design in context | [Edit in context](cmd:assembly.editInContext) or [New part in context](cmd:assembly.newPartInContext) captures a neighbour's faces and edges into the part's Component | Parts live in separate Components but must fit a neighbour as it sits in the assembly |
| Scaffold Component + Derived | One Component holds the shared sketches; each part Component derives them and builds in place. See [Scaffold Components](guide:asm-scaffold-components) | Many parts share sizes and hole patterns that must stay aligned as the design grows |

Design in context is the most powerful and the one to use with care: see [Design in context, its risks](guide:asm-design-in-context).

**A workflow that holds up.**

1. Start with the part that sets the layout (the frame, the base, the chassis). Put its key sizes in variables.
2. Insert it first in the assembly: it is fixed at the origin and everything is placed against it.
3. Bring in bought parts bottom-up, from the standard parts library or another document, and mate them.
4. Design the parts that must fit those in context, taking as few references as you can, from faces that define the interface.
5. Mate everything with mates that match how it really moves, then check the degrees of freedom: only the intended motion should be left. See [Every mate type](guide:asm-mate-types).
6. After every layout change, update contexts deliberately and check interference at both ends of every motion.

**Rule of thumb.** Dependencies should point one way: from the layout to the details, never back. If a part both drives its neighbour and is sized by it, split the decision out into a variable or a layout part that both read.

Try it: [New part in context](lesson:asm-new-in-context), [Edit in context](lesson:asm-edit-in-context) and the [top-down vice project](lesson:asm-project-vice).
