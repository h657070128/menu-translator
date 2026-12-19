"use strict";
const ordering = require("./menu-fact-light-choices");

// Use the printed group schedule as the size source for each applicable dish.
// The size IDs remain per dish; the underlying print and price evidence remains
// group-owned, at the real position on the page.
const hasTable = node => ["sizes","rows"].some(k => {
  const value=node.value[k];
  return value != null && (!Array.isArray(value) || value.length>0);
});
function makeOrdering(input) {
  const [unassigned, local, shared, page] = input.levels;
  const tables = shared.filter(hasTable);
  if (!tables.length || local.some(n => hasTable(n) || n.value.price_text != null))
    return ordering.makeOrdering(input);
  const group=tables[0], {sizes,rows}=group.value;
  const ambiguous=tables.length!==1 || shared.some(n=>n.value.price_text!=null) ||
    (Array.isArray(sizes) && sizes.length>0 && Array.isArray(rows) && rows.length>0);
  const value=ambiguous ? {sizes:{}} : {};
  if (!ambiguous) for (const k of ["sizes","rows"]) {
    const cells=group.value[k];
    if (cells!=null && (!Array.isArray(cells)||cells.length)) value[k]=cells;
  }
  const localTable={...group,value};
  const pageWithoutPrices=page.map(n=>{
    const {price_text,...value}=n.value;
    return {...n,value};
  });
  return ordering.makeOrdering({...input,levels:[unassigned,[localTable,...local],shared,pageWithoutPrices],
    evidence(owner,path,...fact) {
      const fromGroup = owner==="size" && group.path.every((v,i)=>path[i]===v) &&
        ["sizes","rows"].includes(path[group.path.length]);
      return input.evidence(fromGroup?"group":owner,path,...fact);
    }});
}
module.exports={makeOrdering};
